//! Obsidian Excalidraw 的 compressed-json 使用 [LZ-String](https://pieroxy.net/blog/pages/lz-string/index.html)。
//! 按 JavaScript 的 UTF-16 码元扩展字典。每个变长码低位先行，每组六位高位在前，
//! 直接映射到 Base64 字母表，所以末尾可能有三个等号，不能套用普通字节 Base64。
use std::{collections::HashMap, str::Chars};

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const MAX_TEXT: usize = 128 * 1024 * 1024;
const MAX_ENCODED: usize = 224 * 1024 * 1024;
const MAX_DICT: usize = 12 * 1024 * 1024;
const TOO_LARGE: &str = "Excalidraw 压缩数据超出大小或字典限制";
const INVALID: &str = "Excalidraw 的 LZ-String 压缩数据无效";
const END: u32 = 2;

#[derive(Default)]
struct Writer {
    result: String,
    bits: u32,
    available: u32,
}

impl Writer {
    fn put(&mut self, code: u32, width: u32) {
        // 字典上限使最大码宽为 24，上一轮最多还剩 5 位。
        self.bits |= code << self.available;
        self.available += width;
        while self.available >= 6 {
            let index = (self.bits as u8).reverse_bits() >> 2;
            self.result.push(ALPHABET[index as usize] as char);
            self.bits >>= 6;
            self.available -= 6;
        }
    }

    fn finish(mut self, width: u32) -> String {
        self.put(END, width);
        // 官方实现结束时一定冲刷一组，包括结束码恰好填满上一组的情况。
        self.put(0, 6 - self.available);
        while !self.result.len().is_multiple_of(4) {
            self.result.push('=');
        }
        self.result
    }
}

#[derive(Clone, Copy)]
struct Word {
    index: u32,
    literal: Option<u16>,
}

impl Word {
    fn emit(self, stream: &mut Writer, known: &mut u32) {
        // 编码器比解码器先注册了后继码元。发码宽度只取决于解码端已知的字典长度。
        let width = known.ilog2() + 1;
        if let Some(unit) = self.literal {
            let wide = unit > 255;
            stream.put(u32::from(wide), width);
            stream.put(u32::from(unit), if wide { 16 } else { 8 });
            *known += 1;
        } else {
            stream.put(self.index, width);
        }
        *known += 1;
    }
}

pub(super) fn compress_base64(input: &str) -> Result<String, String> {
    if input.len() > MAX_TEXT {
        return Err(TOO_LARGE.into());
    }
    // 用 (前缀编号, 末码元) 表示下一词，不拷贝整个 UTF-16 前缀。0 表示空前缀。
    let mut dictionary = HashMap::<(u32, u16), u32>::new();
    let mut stream = Writer::default();
    let mut known = 2u32;
    let mut word = Word {
        index: 0,
        literal: None,
    };
    for unit in input.encode_utf16() {
        if let Some(&code) = dictionary.get(&(word.index, unit)) {
            word = Word {
                index: code,
                literal: None,
            };
            continue;
        }
        if dictionary.len() + 5 > MAX_DICT {
            return Err(TOO_LARGE.into());
        }
        dictionary.try_reserve(2).map_err(|_| TOO_LARGE)?;
        // 新字符必须在“旧词+当前字符”之前占位，否则后续所有字典编号都会错一位。
        let next = dictionary.len() as u32 + 3;
        let character = *dictionary.entry((0, unit)).or_insert(next);
        if word.index != 0 {
            word.emit(&mut stream, &mut known);
            let combination = dictionary.len() as u32 + 3;
            dictionary.insert((word.index, unit), combination);
        }
        word = Word {
            index: character,
            literal: (character == next).then_some(unit),
        };
    }
    if word.index != 0 {
        word.emit(&mut stream, &mut known);
    }
    Ok(stream.finish(known.ilog2() + 1))
}

struct Reader<'a> {
    source: Chars<'a>,
    bits: u32,
    available: u32,
    digits: usize,
}

impl<'a> Reader<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            source: input.chars(),
            bits: 0,
            available: 0,
            digits: 0,
        }
    }

    fn next(&mut self) -> Option<char> {
        self.source.find(|c| !c.is_whitespace())
    }

    fn get(&mut self, width: u32) -> Result<u32, String> {
        while self.available < width {
            let digit = match self.next() {
                Some(c @ 'A'..='Z') => c as u8 - b'A',
                Some(c @ 'a'..='z') => c as u8 - b'a' + 26,
                Some(c @ '0'..='9') => c as u8 - b'0' + 52,
                Some('+') => 62,
                Some('/') => 63,
                _ => return Err(INVALID.into()),
            };
            self.digits += 1;
            self.bits |= u32::from(digit.reverse_bits() >> 2) << self.available;
            self.available += 6;
        }
        let value = self.bits & ((1 << width) - 1);
        self.bits >>= width;
        self.available -= width;
        Ok(value)
    }

    fn finish(mut self) -> Result<(), String> {
        if self.bits != 0 {
            return Err(INVALID.into());
        }
        if self.available == 0 {
            if self.next() != Some('A') {
                return Err(INVALID.into());
            }
            self.digits += 1;
        }
        let mut padding = 0;
        while let Some(c) = self.next() {
            if c != '=' || padding == 3 {
                return Err(INVALID.into());
            }
            padding += 1;
        }
        if padding > 0 && !(self.digits + padding).is_multiple_of(4) {
            return Err(INVALID.into());
        }
        Ok(())
    }
}

/// 每个词都是已生成输出中的连续区间。扩展词“上一词 + 当前首码元”也正好连续，
/// 因此只存起点和长度，不递归展开前缀，不为每个字典项复制输出。
#[derive(Clone, Copy, Default)]
struct Span {
    start: u32,
    len: u32,
}

pub(super) fn decompress_base64(input: &str) -> Result<String, String> {
    decode(input, MAX_TEXT, MAX_DICT)
}

fn decode(input: &str, text_limit: usize, dict_limit: usize) -> Result<String, String> {
    if input.len() > MAX_ENCODED {
        return Err(TOO_LARGE.into());
    }
    let mut stream = Reader::new(input);
    let mut units = Vec::<u16>::new();
    let mut dictionary = vec![Span::default(); 3];
    let mut previous = None;
    loop {
        let code = stream.get(dictionary.len().ilog2() + 1)?;
        if code == END {
            stream.finish()?;
            break;
        }
        let literal = code < END;
        let new_entries = usize::from(literal) + usize::from(previous.is_some());
        if dictionary.len() + new_entries > dict_limit {
            return Err(TOO_LARGE.into());
        }
        dictionary.try_reserve(new_entries).map_err(|_| TOO_LARGE)?;
        let start = units.len();
        if literal {
            if start >= text_limit {
                return Err(TOO_LARGE.into());
            }
            units.try_reserve(1).map_err(|_| TOO_LARGE)?;
            units.push(stream.get(if code == 0 { 8 } else { 16 })? as u16);
            dictionary.push(Span {
                start: start as u32,
                len: 1,
            });
        } else {
            let code = code as usize;
            // 当新词为“上一词 + 上一词首码元”时，编码器可以提前一拍使用新编号。
            let repeated = code == dictionary.len();
            let (from, len) = if repeated {
                let from = previous.ok_or(INVALID)?;
                (from, start - from)
            } else {
                let span = dictionary.get(code).ok_or(INVALID)?;
                (span.start as usize, span.len as usize)
            };
            let needed = len + usize::from(repeated);
            if needed > text_limit - start {
                return Err(TOO_LARGE.into());
            }
            units.try_reserve(needed).map_err(|_| TOO_LARGE)?;
            units.extend_from_within(from..from + len);
            if repeated {
                units.push(units[from]);
            }
        }
        if let Some(last) = previous.replace(start) {
            dictionary.push(Span {
                start: last as u32,
                len: (start - last + 1) as u32,
            });
        }
    }
    drop(dictionary);
    // UTF-16 码元数只是 UTF-8 字节数的下界。逐个标量转换并再次限额，拒绝孤立代理项。
    let mut result = String::new();
    result.try_reserve(units.len()).map_err(|_| TOO_LARGE)?;
    for scalar in char::decode_utf16(units) {
        let c = scalar.map_err(|_| "Excalidraw 压缩数据含无效 UTF-16")?;
        if result.len() + c.len_utf8() > text_limit {
            return Err(TOO_LARGE.into());
        }
        result.push(c);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    // 固定样本由 npm lz-string@1.5.0 的 compressToBase64 生成并反向校验。
    #[test]
    fn javascript_fixtures_are_byte_exact_in_both_directions() {
        for (raw, encoded) in [
            ("", "Q==="),
            ("a", "IZA="),
            ("AB", "IIISA==="),
            ("AAA", "IIo="),
            ("aaaaaa", "IY1A"),
            ("Hello world!", "BIUwNmD2AEDukCcwBMCEQ==="),
            ("TOBEORNOTTOBEORTOBEORNOT", "CoeQQgoiBKByLFJGSpwUA==="),
            ("\0ÿĀ\u{ffff}", "AAf8AICP//Q="),
            ("山野放映室", "o46jnEx8poBGaCXaQ==="),
            ("🚀💡👩‍💻", "rwbgC96Qp3kSx3FgCZG6doA="),
            ("😀😀✈️", "rwbgA92CHJHg/o=="),
            (
                "中文画布🦀\r\n第二行",
                "rRynDTTcrowHqHwbgBuwsAKEDTegYuUDIRQ=",
            ),
            (
                r#"{"type":"excalidraw","version":2,"elements":[{"id":"A","type":"text","text":"新画布✏️👩‍🔬"}]}"#,
                "N4IgLgngDgpiBcIYA8DGBDANgSwCYCd0B3EAGhADcZ8BnbAewDsEAmcmTGAWxkbBoQBtUHgQgAgmXDQ4iMCjBT5yRYkANpoG5XQMB6geHJA8H+BeDcCWO4FgCA4BpdkAF8AulaA=",
            ),
        ] {
            assert_eq!(compress_base64(raw).unwrap(), encoded);
            assert_eq!(decompress_base64(encoded).unwrap(), raw);
        }
    }

    #[test]
    fn accepts_folded_payload_and_omitted_equals() {
        assert_eq!(
            decompress_base64("\r\n  o46jnE\n\tx8poB\u{3000}GaCXaQ==\r\n= \t").unwrap(),
            "山野放映室"
        );
        assert_eq!(decompress_base64("IIISA").unwrap(), "AB");
        assert_eq!(decompress_base64("Q").unwrap(), "");
    }

    #[test]
    fn rejects_bad_padding_invalid_codes_truncation_and_isolated_surrogates() {
        for bad in [
            "", "  ", "!", "Q====", "Q=", "QA==", "Q==a", "R===", "////", "=", "I", "gAbQ", "v/7Q",
        ] {
            assert!(decompress_base64(bad).is_err(), "意外接受 {bad:?}");
        }
        let valid = "N4IgLgngDgpiBcIYA8DGBDANgSwCYCd0B3EAGhADcZ8BnbAewDsEAmcmTGAWxkbBoQBtUHgQgAgmXDQ4iMCjBT5yRYkANpoG5XQMB6geHJA8H+BeDcCWO4FgCA4BpdkAF8AulaA";
        for i in 0..valid.len() {
            assert!(
                decompress_base64(&valid[..i]).is_err(),
                "意外接受截断至 {i} 个字符的流"
            );
        }
    }

    #[test]
    fn enforces_dictionary_utf16_and_utf8_limits_before_returning_text() {
        let repeated = compress_base64(&"a".repeat(20000)).unwrap();
        assert_eq!(decode(&repeated, 20000, 300).unwrap().len(), 20000);
        assert_eq!(decode(&repeated, 19999, 300).unwrap_err(), TOO_LARGE);
        assert_eq!(decode(&repeated, 20000, 120).unwrap_err(), TOO_LARGE);
        let rune = compress_base64("🦀").unwrap();
        assert_eq!(decode(&rune, 4, 12).unwrap(), "🦀");
        assert_eq!(decode(&rune, 3, 12).unwrap_err(), TOO_LARGE);
    }

    #[test]
    fn transitions_across_many_code_widths_preserve_unicode() {
        let slow_growth = "👩‍💻🦀世界".repeat(4096);
        let new_units: String = (0..=0x1_7fff).filter_map(char::from_u32).collect();
        for text in [&slow_growth, &new_units] {
            let encoded = compress_base64(text).unwrap();
            assert_eq!(encoded.len() % 4, 0);
            assert_eq!(decompress_base64(&encoded).unwrap(), *text);
        }
    }
}
