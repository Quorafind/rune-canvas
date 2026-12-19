// URL 的创建和释放属于宿主。每张卡独立控制播放，静音自动预览可复用本画布的解码器。
export function mediaKind(file) {
  // 文件名允许含有 #，仅在尾部没有扩展名时去掉查询参数和片段。
  const raw = String(file).toLowerCase();
  const path = /\.[a-z0-9]+$/.test(raw) ? raw : raw.split(/[?#]/, 1)[0];
  if (/\.(png|jpe?g|webp|gif|svg|bmp|avif|ico|apng|tiff?)$/.test(path)) return 'image';
  if (/\.(mp3|m4a|aac|wav|flac|opus|weba|ogg|oga|aiff?)$/.test(path) ||
      /(?:^|[\\/])录音-\d{8}-.*\.webm$/.test(path)) return 'audio';
  if (/\.(mp4|webm|m4v|mov|ogv|mkv|avi|mpe?g)$/.test(path)) return 'video';
  return null;
}

function mediaElement(parent, tag, name, text) {
  const el = parent.ownerDocument.createElement(tag);
  el.className = name;
  if (text !== undefined) el.textContent = text;
  parent.append(el);
  return el;
}

const mediaIcons = {
  play: 'M7 4 20 12 7 20Z',
  pause: 'M8 5V19 M16 5V19',
  muted: 'M3 9H7L12 5V19L7 15H3Z M16 10 21 15 M21 10 16 15',
  sound: 'M3 9H7L12 5V19L7 15H3Z M16 9Q19 12 16 15 M19 6Q25 12 19 18',
  pip: 'M9 19H3V5H21V9 M12 12H21V19H12Z',
  save: 'M5 12 10 17 20 6',
  close: 'M6 6 18 18 M18 6 6 18',
  mic: 'M9 5A3 3 0 0 1 15 5V11A3 3 0 0 1 9 11Z M5 10V11A7 7 0 0 0 19 11V10 M12 18V22',
};

function mediaIcon(parent, icon) {
  const svg = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = parent.ownerDocument.createElementNS(svg.namespaceURI, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', mediaIcons[icon]);
  svg.append(path);
  parent.append(svg);
}

function mediaLabel(button, icon, label) {
  button.title = label;
  button.setAttribute('aria-label', label);
  button.replaceChildren();
  mediaIcon(button, icon);
}

function mediaButton(parent, icon, label, click) {
  const button = mediaElement(parent, 'button', 'rc-media-btn');
  button.type = 'button';
  button.dataset.interactive = '';
  mediaLabel(button, icon, label);
  button.addEventListener('click', click);
  return button;
}

function mediaTime(seconds) {
  if (!Number.isFinite(seconds)) return '--:--';
  const total = Math.floor(Math.max(0, seconds));
  return String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
}

// 近景直接呈现浏览器的视频纹理。远景在设备支持时异步缩小到屏幕需要的像素，
// 单路最多一个在途位图。首帧成功前以及位图转换失败时始终使用原视频。
function videoPreview(root, video) {
  const win = root.ownerDocument.defaultView;
  const canvas = root.ownerDocument.createElement('canvas');
  canvas.className = 'rc-media-preview';
  canvas.setAttribute('aria-hidden', 'true');
  const canSample = video.requestVideoFrameCallback && win.createImageBitmap;
  const output = canSample && canvas.getContext('bitmaprenderer');
  let side = 0, ticket = null, busy = false, disabled = false, last = -Infinity, generation = 0;

  function schedule() {
    if (side && !busy && !disabled && ticket === null && !video.paused) {
      ticket = video.requestVideoFrameCallback(sample);
    }
  }

  function reset() {
    generation++;
    side = 0;
    if (ticket !== null) video.cancelVideoFrameCallback(ticket);
    ticket = null;
    canvas.remove();
    if (output) output.transferFromImageBitmap(null);
  }

  async function sample(now) {
    ticket = null;
    if (!side || video.paused) return;
    if (!video.videoWidth || now - last < 1000 / 15 - 1) {
      schedule();
      return;
    }
    last = now;
    busy = true;
    const version = generation;
    const ratio = Math.min(1, side / Math.max(video.videoWidth, video.videoHeight));
    let bitmap;
    try {
      bitmap = await win.createImageBitmap(video, {
        resizeWidth: Math.max(1, Math.round(video.videoWidth * ratio)),
        resizeHeight: Math.max(1, Math.round(video.videoHeight * ratio)),
        resizeQuality: 'low',
      });
      if (generation !== version || !side || video.paused) return;
      if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
      if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
      output.transferFromImageBitmap(bitmap);
      if (!canvas.parentNode) root.insertBefore(canvas, video.nextSibling);
    } catch {
      if (generation === version) {
        disabled = true;
        reset();
      }
    } finally {
      bitmap?.close();
      busy = false;
      schedule();
    }
  }

  return {
    update(visible, extent, count, moving) {
      if (!output || disabled) return;
      // 少量视频直接交给浏览器合成，避免每帧再缩图、上传和覆盖一次。
      // 相机运动时直接呈现仍在播放的原视频，取消额外的位图生成与上传。
      const distant = !moving && count >= 6 && extent < (side ? 640 : 480);
      if (!visible || !distant || video.paused || !video.muted) {
        if (side) reset();
        return;
      }
      side = Math.min(512, Math.max(64, 2 ** Math.ceil(Math.log2(extent || 1))));
      schedule();
    },
    reset,
  };
}

function mediaPlayer(root, url, kind, file, onError, pool) {
  const video = kind === 'video';
  const doc = root.ownerDocument;
  const player = mediaElement(root, kind, 'rc-media-player');
  let preview, shared, handoff, moving = false, zoomOnly = false, interrupted = false;
  const label = file.split(/[\\/]/).pop();
  let alive = true, visible = false, manualPause = false, blocked = false, pending = false;
  let extent = 0, count = 0;
  player.preload = 'metadata';
  player.loop = video;
  player.playsInline = true;
  player.muted = video;
  player.defaultMuted = video;
  player.setAttribute('aria-label', label);
  function current() { return shared?.source || player; }
  // 只有交互的那张卡片退出共享时间线。独立解码首帧到达前仍保留先前的完整帧。
  function makeIndependent(at = current().currentTime, zoom = false) {
    zoomOnly = zoom;
    if (!shared) return;
    if (shared.canvas.parentNode) handoff = shared.canvas;
    const old = shared;
    shared = null;
    old.release();
    root.dataset.playback = 'direct';
    if (!player.src) player.src = url;
    if (Number.isFinite(at) && at > 0) player.currentTime = at;
    status();
  }
  function ready() {
    if (handoff && !player.seeking && player.readyState >= 2) {
      handoff.remove();
      handoff = null;
    }
  }
  function recover() {
    if (alive && shared) {
      makeIndependent();
      playback();
    }
  }
  function share(at) {
    shared = pool.join(url, root, player, {status, progress, fallback: recover, attached}, at);
    zoomOnly = false;
    if (!shared) return;
    root.dataset.playback = 'shared';
    // 缩回远景后先保留原视频，镜像首帧成功上屏后才释放额外解码器。
    function attached() {
      handoff?.remove();
      handoff = null;
      if (player.src) {
        player.pause();
        player.removeAttribute('src');
        player.load();
      }
    }
  }
  if (!video) {
    const title = mediaElement(root, 'div', 'rc-media-track');
    mediaIcon(title, 'mic');
    mediaElement(title, 'span', '', label).title = label;
  }

  const controls = mediaElement(root, 'div', 'rc-media-controls');
  controls.dataset.interactive = '';
  const play = mediaButton(controls, 'play', '播放', () => {
    manualPause = !current().paused || pending;
    makeIndependent();
    blocked = false;
    if (manualPause) {player.pause();status();}
    else start(true);
  });
  const time = mediaElement(controls, 'span', 'rc-media-clock', '00:00');
  const seek = mediaElement(controls, 'input', 'rc-media-seek');
  seek.type = 'range';
  seek.min = 0;
  seek.max = 1;
  seek.step = 'any';
  seek.value = 0;
  seek.disabled = true;
  seek.setAttribute('aria-label', '播放进度');
  seek.addEventListener('input', () => {
    const playing = !current().paused;
    const total = current().duration;
    if (!Number.isFinite(total)) return;
    const to = total * Number(seek.value);
    if (shared) makeIndependent(to);
    else { zoomOnly = false; player.currentTime = to; }
    if (playing) start(true);
  });
  const duration = mediaElement(controls, 'span', 'rc-media-clock rc-media-duration', '--:--');
  const mute = mediaButton(controls, 'sound', '静音', () => {
    const playing = !current().paused;
    makeIndependent();
    player.muted = !player.muted;
    if (playing) start(true);
  });
  if (video && doc.pictureInPictureEnabled && player.requestPictureInPicture) {
    mediaButton(controls, 'pip', '切换画中画', async () => {
      try {
        zoomOnly = false;
        if (shared) {
          makeIndependent();
          await start(true);
          if (!alive) return;
        }
        if (doc.pictureInPictureElement === player) await doc.exitPictureInPicture();
        else await player.requestPictureInPicture();
      } catch {
        if (alive) onError('当前视频暂时无法进入画中画');
      }
    });
  }

  function progress() {
    const source = current(), total = source.duration;
    const position = mediaTime(source.currentTime);
    const end = mediaTime(total);
    if (time.textContent !== position) time.textContent = position;
    if (duration.textContent !== end) duration.textContent = end;
    const disabled = !Number.isFinite(total) || total <= 0;
    if (seek.disabled !== disabled) seek.disabled = disabled;
    seek.value = disabled ? 0 : source.currentTime / total;
  }

  let wasPaused, wasMuted;
  function status() {
    const source = current();
    if (wasPaused !== source.paused) {
      wasPaused = source.paused;
      root.dataset.playing = String(!source.paused);
      mediaLabel(play, source.paused ? 'play' : 'pause', source.paused ? '播放' : '暂停');
    }
    if (wasMuted !== source.muted) {
      wasMuted = source.muted;
      mediaLabel(mute, source.muted ? 'muted' : 'sound', source.muted ? '取消静音' : '静音');
    }
    updatePreview();
  }
  function updatePreview() {
    if (!video || !alive || shared) return;
    if (!preview && visible && count >= 6 && !moving) preview = videoPreview(root, player);
    preview?.update(visible && doc.pictureInPictureElement !== player, extent, count, moving);
  }

  async function start(explicit) {
    if (pending || !alive || shared || !player.paused || manualPause || blocked) return;
    interrupted = false;
    pending = true;
    try {
      await player.play();
    } catch (error) {
      if (alive && error.name !== 'AbortError' && (explicit || !doc.hidden)) {
        blocked = true;
        if (explicit) onError('此媒体无法播放，请检查文件或浏览器支持的编码');
      }
    } finally {
      pending = false;
      if (alive) status();
      if (interrupted && visible && player.paused) void start(false);
    }
  }

  function playback() {
    if (!alive || !video) return;
    // 两个阈值避免缩放临界点反复开关解码器。手动调整过的时间线永不重新并入。
    if (zoomOnly && visible && !moving && extent < 768) share(player.currentTime);
    if (shared) {
      // 大幅放大后回到原视频纹理；仅在停止缩放后切换。
      if (visible && !moving && extent > 1024) makeIndependent(current().currentTime, true);
      else { shared.update(visible, extent, moving); return; }
    }
    const pinned = doc.pictureInPictureElement === player;
    if (!visible && !pinned) {
      if (pending) interrupted = true;
      if (!player.paused || pending) player.pause();
    } else if (player.paused) {
      start(false);
    }
    updatePreview();
  }

  function resumeVisible() {
    if (alive && !doc.hidden && !shared && visible && !manualPause) playback();
  }
  if (video) {
    doc.addEventListener?.('visibilitychange', resumeVisible);
    player.addEventListener('seeking', () => preview?.reset());
    player.addEventListener('loadeddata', ready);
    player.addEventListener('seeked', ready);
    player.addEventListener('seeked', playback);
    player.addEventListener('enterpictureinpicture', playback);
  } else if (/\.(webm|weba)$/i.test(file)) {
    // MediaRecorder 的 WebM 可能没有时长字段。仅对本地音频求尾，完成后归零。
    player.addEventListener('loadedmetadata', () => {
      if (player.duration !== Infinity || !player.paused || !alive) return;
      player.addEventListener('seeked', () => {
        if (alive && player.paused) player.currentTime = 0;
      }, { once: true });
      player.currentTime = Number.MAX_SAFE_INTEGER;
    }, { once: true });
  }
  for (const event of ['play', 'pause', 'volumechange']) player.addEventListener(event, status);
  for (const event of ['timeupdate', 'durationchange']) player.addEventListener(event, progress);
  player.addEventListener('leavepictureinpicture', playback);
  player.addEventListener('error', () => {
    if (!alive) return;
    blocked = true;
    onError('无法解码媒体文件 ' + label);
  });
  if (video && pool) share(0);
  if (video) root.dataset.playback = shared ? 'shared' : 'direct';
  status();
  if (!shared) player.src = url;

  return {
    update(view) {
      const size = Math.max(view.width, view.height) * (doc.defaultView.devicePixelRatio || 1);
      if (visible === view.visible && count === view.videoCount &&
          moving === !!view.moving && (extent === size || (!shared && !zoomOnly && count < 6))) return;
      visible = view.visible;
      moving = !!view.moving;
      extent = size;
      count = view.videoCount;
      playback();
    },
    destroy() {
      if (!alive) return;
      alive = false;
      visible = false;
      if (video) doc.removeEventListener?.('visibilitychange', resumeVisible);
      shared?.release();
      shared = null;
      handoff?.remove();
      preview?.reset();
      if (doc.pictureInPictureElement === player) doc.exitPictureInPicture().catch(() => {});
      player.pause();
      player.removeAttribute('src');
      player.load();
      root.remove();
    },
  };
}

export function createMedia(parent, url, file, { backgroundStyle, onError = () => {}, videoPool } = {}) {
  const kind = mediaKind(file);
  const root = mediaElement(parent, 'div', 'rc-media rc-media-' + kind);
  if (kind === 'video' || kind === 'audio') return mediaPlayer(root, url, kind, file, onError, videoPool);
  if (backgroundStyle) root.dataset.background = backgroundStyle;
  const image = mediaElement(root, 'img', 'rc-media-image-content');
  image.decoding = 'async';
  image.draggable = false;
  image.alt = backgroundStyle ? '' : file.split(/[\\/]/).pop();
  image.onerror = () => onError('无法读取图片 ' + file);
  if (backgroundStyle === 'repeat') {
    image.onload = () => {
      root.style.backgroundImage = 'url(' + JSON.stringify(url) + ')';
      image.remove();
    };
  }
  const pip = parent.ownerDocument.defaultView.documentPictureInPicture;
  let pinned, removed = false;
  if (!backgroundStyle && pip?.requestWindow) {
    const pin = mediaButton(root, 'pip', '图片画中画', async () => {
      if (pinned && !pinned.closed) return pinned.close();
      pin.disabled = true;
      const scale = Math.min(1, 640 / Math.max(image.naturalWidth, image.naturalHeight));
      try {
        const win = await pip.requestWindow({
          width: Math.max(200, Math.round(image.naturalWidth * scale)),
          height: Math.max(120, Math.round(image.naturalHeight * scale)),
        });
        if (removed) return win.close();
        pinned = win;
        pin.setAttribute('aria-pressed', 'true');
        win.addEventListener('pagehide', () => {
          if (pinned !== win) return;
          pinned = null;
          pin.setAttribute('aria-pressed', 'false');
        }, { once: true });
        // 复制图像引用，画布原件留在原位，置顶窗自行适配尺寸。
        const copy = win.document.createElement('img');
        copy.alt = image.alt;
        copy.src = image.src;
        Object.assign(copy.style, { width: '100vw', height: '100vh', objectFit: 'contain' });
        Object.assign(win.document.body.style, { margin: '0', background: '#121b20', overflow: 'hidden' });
        win.document.body.append(copy);
      } catch {
        if (!removed) onError('当前窗口不支持图片画中画');
      } finally {
        pin.disabled = false;
      }
    });
  }
  image.src = url;
  return {
    update({ visible }) {
      const priority = visible ? 'high' : 'low';
      if (image.fetchPriority !== priority) image.fetchPriority = priority;
    },
    destroy() {
      removed = true;
      if (pinned && !pinned.closed) pinned.close();
      image.onload = image.onerror = null;
      image.removeAttribute('src');
      root.remove();
    },
  };
}

function recordingName(type) {
  const date = new Date();
  const two = n => String(n).padStart(2, '0');
  const day = date.getFullYear() + two(date.getMonth() + 1) + two(date.getDate());
  const clock = two(date.getHours()) + two(date.getMinutes()) + two(date.getSeconds());
  const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' :
    type.includes('wav') ? 'wav' : 'weba';
  return '录音-' + day + '-' + clock + '-' + String(date.getMilliseconds()).padStart(3, '0') + '.' + ext;
}

// 仅由工具栏的录音按钮调用。暂停时同时禁用音轨，电平分析不接入扬声器。
export function createRecorder(parent, { onClip, onError = () => {}, onStop = () => {} }) {
  const win = parent.ownerDocument.defaultView;
  const root = mediaElement(parent, 'section', 'rc-recorder');
  root.dataset.interactive = '';
  root.setAttribute('aria-label', '录音');
  const row = mediaElement(root, 'div', 'rc-record-row');
  const state = mediaElement(row, 'span', 'rc-record-state', '正在请求麦克风');
  state.setAttribute('role', 'status');
  const time = mediaElement(row, 'span', 'rc-media-clock', '00:00');
  const cancel = mediaButton(row, 'close', '取消录音', close);
  const meter = mediaElement(root, 'div', 'rc-record-meter');
  meter.setAttribute('aria-label', '麦克风电平');
  meter.setAttribute('role', 'meter');
  meter.setAttribute('aria-valuemin', '0');
  meter.setAttribute('aria-valuemax', '100');
  const bars = Array.from({ length: 44 }, () => mediaElement(meter, 'i', ''));
  const samples = new Float32Array(256);
  const history = new Float32Array(bars.length);
  const actions = mediaElement(root, 'div', 'rc-record-actions');
  const pause = mediaButton(actions, 'pause', '暂停录音', togglePause);
  const save = mediaButton(actions, 'save', '停止并保存', stop);
  pause.append('暂停');
  save.append('停止并保存');
  save.disabled = pause.disabled = true;

  let stream, recorder, context, analyser, timer, startedAt;
  let elapsed = 0, recording = false, ended = false, disposed = false, saving = false;
  let chunks = [], clip;
  const now = () => win.performance.now();

  function release() {
    win.clearInterval(timer);
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
    if (context) context.close().catch(() => {});
    context = analyser = null;
  }

  function destroy() {
    if (disposed) return;
    disposed = true;
    win.removeEventListener('pagehide', destroy);
    if (recorder) {
      recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
      if (recorder.state !== 'inactive') {
        try { recorder.stop(); } catch { /* 轨道可能已经被系统收回。 */ }
      }
    }
    release();
    clip = null;
    chunks = [];
    root.remove();
  }

  function close() {
    if (disposed || saving) return;
    destroy();
    onStop();
  }

  function fail(message) {
    if (disposed) return;
    close();
    onError(message);
  }

  function level() {
    if (disposed || !recording) return;
    const text = mediaTime((elapsed + now() - startedAt) / 1000);
    if (time.textContent !== text) time.textContent = text;
    if (!analyser?.getFloatTimeDomainData) return;
    analyser.getFloatTimeDomainData(samples);
    let power = 0;
    for (const sample of samples) power += sample * sample;
    const value = Math.min(1, 4 * Math.sqrt(power / samples.length));
    meter.setAttribute('aria-valuenow', String(Math.round(value * 100)));
    history.copyWithin(0, 1);
    history[history.length - 1] = value;
    for (let i = 0; i < bars.length; i++) {
      bars[i].style.transform = 'scaleY(' + Math.max(0.075, history[i]) + ')';
    }
  }

  function togglePause() {
    if (disposed || ended || !recorder || recorder.state === 'inactive') return;
    if (recording) {
      recorder.pause();
      elapsed += now() - startedAt;
    } else {
      recorder.resume();
      startedAt = now();
    }
    recording = !recording;
    for (const track of stream.getAudioTracks()) track.enabled = recording;
    state.textContent = recording ? '录音中' : '已暂停';
    root.dataset.recording = String(recording);
    mediaLabel(pause, recording ? 'pause' : 'play', recording ? '暂停录音' : '继续录音');
    pause.append(recording ? '暂停' : '继续');
  }

  async function commit() {
    if (disposed || saving || !clip) return;
    saving = save.disabled = cancel.disabled = true;
    state.textContent = '正在保存';
    try {
      await onClip(clip);
      saving = false;
      close();
    } catch (error) {
      if (disposed) return;
      saving = save.disabled = cancel.disabled = false;
      state.textContent = '保存失败';
      mediaLabel(save, 'save', '重试保存');
      save.append('重试保存');
      onError(error?.message || '录音保存失败，可在录音面板重试');
    }
  }

  function stop() {
    if (disposed || saving) return;
    if (clip) return commit();
    if (ended) return;
    if (!recorder) return close();
    ended = true;
    save.disabled = pause.disabled = true;
    state.textContent = '正在生成录音';
    root.dataset.recording = 'false';
    if (recorder.state !== 'inactive') recorder.stop();
    // 不等待宿主写入文件就释放硬件。最后一个数据分块在 stop 事件前到达。
    release();
  }

  async function requestMicrophone() {
    const api = win.navigator.mediaDevices;
    const Recorder = win.MediaRecorder;
    if (!api?.getUserMedia || !Recorder) {
      fail('麦克风需要支持录音的浏览器和 HTTPS、本机地址或桌面客户端');
      return;
    }
    try {
      const input = await api.getUserMedia({ audio: true, video: false });
      // 授权对话框显示期间用户可能已关闭面板或切换文档。
      if (disposed) {
        for (const track of input.getTracks()) track.stop();
        return;
      }
      stream = input;
      const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4']
        .find(type => Recorder.isTypeSupported?.(type));
      recorder = new Recorder(stream, mimeType ? { mimeType } : {});
      recorder.ondataavailable = event => {
        if (!disposed && event.data.size) chunks.push(event.data);
      };
      recorder.onerror = () => fail('录音中断，请检查麦克风是否可用');
      recorder.onstop = () => {
        if (disposed) return;
        ended = true;
        pause.disabled = true;
        root.dataset.recording = 'false';
        release();
        if (!chunks.length) return fail('没有收到音频，请检查麦克风输入');
        const type = (chunks[0].type || recorder.mimeType || mimeType || 'audio/webm').split(';')[0];
        clip = new win.File(chunks, recordingName(type), { type });
        chunks = [];
        commit();
      };
      try {
        context = new win.AudioContext();
        analyser = context.createAnalyser();
        analyser.fftSize = samples.length;
        context.createMediaStreamSource(stream).connect(analyser);
        context.resume().catch(() => {});
      } catch {
        // 部分 WebView 只提供 MediaRecorder，电平不可用时保留录音和计时。
        analyser = null;
        meter.hidden = true;
      }
      recorder.start(1000);
      recording = true;
      startedAt = now();
      timer = win.setInterval(level, 65);
      root.dataset.recording = 'true';
      state.textContent = '录音中';
      save.disabled = pause.disabled = false;
    } catch (error) {
      fail(error.name === 'NotAllowedError' ? '未获得麦克风权限' : '无法启动录音，请检查输入设备');
    }
  }

  win.addEventListener('pagehide', destroy);
  queueMicrotask(() => { if (!disposed) requestMicrophone(); });
  return { stop, destroy };
}
