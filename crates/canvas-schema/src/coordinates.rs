use std::sync::Arc;

use serde::{Serialize, Serializer};
use serde_json::Number;

use crate::{Color, Extensions, Node, NodeKind};

// 仅带小数或指数的节点需要额外存储。复制节点和后台保存时共享只读原值。
pub(super) type Original = Arc<[Option<(i64, Number)>; 4]>;

pub(super) fn project(values: [Number; 4]) -> serde_json::Result<([i64; 4], Option<Original>)> {
    let mut layout = [0; 4];
    let mut decimals = [const { None }; 4];
    for (i, number) in values.into_iter().enumerate() {
        if let Some(integer) = number.as_i64() {
            layout[i] = integer;
        } else {
            let integer = round_decimal(number.as_str()).ok_or_else(|| {
                let name = ["x", "y", "width", "height"][i];
                <serde_json::Error as serde::de::Error>::custom(format!(
                    "节点 {name} 超出 i64 范围"
                ))
            })?;
            layout[i] = integer;
            decimals[i] = Some((integer, number));
        }
    }
    let original = decimals
        .iter()
        .any(Option::is_some)
        .then(|| Arc::new(decimals));
    Ok((layout, original))
}

// 直接对已由 serde_json 验证的十进制数字取整。大于 2^53 时转 f64 会丢失整数位，
// 在 i64 两端还可能把越界值静默截断。这里只读取有效整数位和首个小数位。
fn round_decimal(raw: &str) -> Option<i64> {
    let negative = raw.starts_with('-');
    let unsigned = raw.strip_prefix('-').unwrap_or(raw);
    let (mantissa, exponent) = unsigned.split_once(['e', 'E']).unwrap_or((unsigned, "0"));
    let point = mantissa.find('.').unwrap_or(mantissa.len());
    let digits = mantissa.bytes().filter(u8::is_ascii_digit);
    let leading = digits.clone().take_while(|&n| n == b'0').count();
    let mut digits = digits.skip(leading).peekable();
    if digits.peek().is_none() {
        return Some(0);
    }
    let exponent = match exponent.parse::<i64>() {
        Ok(value) => value,
        Err(_) if exponent.starts_with('-') => return Some(0),
        Err(_) => return None,
    };
    let places = point as i128 - leading as i128 + i128::from(exponent);
    if places < 0 {
        return Some(0);
    }
    if places > 19 {
        return None;
    }
    let mut magnitude = 0_i128;
    for _ in 0..places {
        magnitude = magnitude * 10 + i128::from(digits.next().unwrap_or(b'0') - b'0');
    }
    let fraction = digits.next().unwrap_or(b'0');
    let limit = i128::from(i64::MAX) + i128::from(negative);
    if magnitude > limit || (magnitude == limit && (fraction != b'0' || digits.any(|d| d != b'0')))
    {
        return None;
    }
    if fraction >= b'5' {
        magnitude += 1;
    }
    i64::try_from(if negative { -magnitude } else { magnitude }).ok()
}

#[derive(Serialize, PartialEq)]
#[serde(untagged)]
enum Coordinate<'a> {
    Integer(i64),
    Source(&'a Number),
}

#[derive(Serialize, PartialEq)]
#[serde(untagged)]
enum OutputKind<'a> {
    Standard(&'a NodeKind),
    Draw {
        #[serde(rename = "type")]
        tag: &'static str,
        file: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        subpath: Option<&'a str>,
    },
}

impl Node {
    fn output_kind(&self) -> OutputKind<'_> {
        // 只恢复该附件原有的类型。普通文件即使名为 *.draw.json 也不自动转换。
        if let NodeKind::File { file, subpath } = &self.kind
            && self.draw_source.as_deref().is_some_and(|original| {
                original == file
                    || (original.to_ascii_lowercase().ends_with(".draw.json")
                        && file.to_ascii_lowercase().ends_with(".draw.json"))
            })
        {
            OutputKind::Draw {
                tag: "draw",
                file,
                subpath: subpath.as_deref(),
            }
        } else {
            OutputKind::Standard(&self.kind)
        }
    }

    fn coordinates(&self) -> [Coordinate<'_>; 4] {
        let values = [self.x, self.y, self.width, self.height];
        std::array::from_fn(|i| {
            if let Some((initial, number)) = self.original.as_ref().and_then(|a| a[i].as_ref())
                && values[i] == *initial
            {
                Coordinate::Source(number)
            } else {
                Coordinate::Integer(values[i])
            }
        })
    }
}

impl PartialEq for Node {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
            && self.coordinates() == other.coordinates()
            && self.color == other.color
            && self.output_kind() == other.output_kind()
            && self.extra == other.extra
    }
}

impl Serialize for Node {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        struct Output<'a> {
            id: &'a str,
            x: Coordinate<'a>,
            y: Coordinate<'a>,
            width: Coordinate<'a>,
            height: Coordinate<'a>,
            #[serde(skip_serializing_if = "Option::is_none")]
            color: Option<&'a Color>,
            #[serde(flatten)]
            kind: OutputKind<'a>,
            #[serde(flatten)]
            extra: &'a Extensions,
        }
        let [x, y, width, height] = self.coordinates();
        Output {
            id: &self.id,
            x,
            y,
            width,
            height,
            color: self.color.as_ref(),
            kind: self.output_kind(),
            extra: &self.extra,
        }
        .serialize(serializer)
    }
}
