// 每个画布拥有自己的静音预览源。一个 URL 只有一条解码时间线。
// 不在画布帧循环中读取视频像素，新的媒体帧到达后才更新镜像。
export function createVideoPool(doc) {
  const feeds = new Map()
  const win = doc.defaultView
  let closed = false
  // Electron 可能在窗口被遮挡时挂起静音视频。返回前台无需等待下一次滚轮事件。
  function resume() {
    if (!doc.hidden) for (const feed of feeds.values()) feed.resume()
  }
  doc.addEventListener?.('visibilitychange', resume)

  function createFeed(url, start) {
    const source = doc.createElement('video')
    if (!source.requestVideoFrameCallback || !source.cancelVideoFrameCallback) return null
    source.muted = source.defaultMuted = source.loop = source.playsInline = true
    source.preload = 'metadata'
    const members = new Set()
    const replicas = new Map()
    let dead = false, pending = false, ticket = null, active = 0, lastFrame = -Infinity
    let interrupted = false
    const clock = () => win.performance.now()

    function cancel() {
      if (ticket !== null) source.cancelVideoFrameCallback(ticket)
      ticket = null
    }

    function schedule() {
      if (!dead && active && ticket === null && !source.paused) {
        ticket = source.requestVideoFrameCallback(frame)
      }
    }

    function paint(now) {
      if (dead || !active || !source.videoWidth || source.readyState < 2) return
      // 本帧相同尺寸只对解码表面缩放一次，其余卡复用同尺寸的画布。
      replicas.clear()
      for (const slot of members) {
        if (!slot.visible) continue
        const hz = slot.moving || slot.extent < 224 ? 15 : 30
        if (now - slot.last < 1000 / hz - 1) continue
        const { canvas, ctx } = slot
        const side = slot.moving && slot.side ? slot.side :
          Math.max(64, Math.min(1024, 2 ** Math.ceil(Math.log2(slot.extent || 1))))
        const ratio = Math.min(1, side / Math.max(source.videoWidth, source.videoHeight))
        const width = Math.max(1, Math.round(source.videoWidth * ratio))
        const height = Math.max(1, Math.round(source.videoHeight * ratio))
        try {
          if (canvas.width !== width) canvas.width = width
          if (canvas.height !== height) canvas.height = height
          ctx.drawImage(replicas.get(side) || source, 0, 0, width, height)
          replicas.set(side, canvas)
          slot.last = now
          slot.side = side
          if (!canvas.parentNode) {
            slot.root.insertBefore(canvas, slot.player.nextSibling)
            slot.attached()
          }
        } catch {
          slot.fallback()
        }
      }
      replicas.clear()
    }

    function frame(now) {
      ticket = null
      lastFrame = now
      paint(now)
      schedule()
    }

    function synchronize() {
      if (dead) return
      if (!active) {
        cancel()
        if (pending) interrupted = true
        if (!source.paused || pending) source.pause()
        return
      }
      if (!source.paused) { schedule(); return }
      if (pending) return
      pending = true
      interrupted = false
      source.play().catch(() => {
        // 只有真正的解码或播放失败才拆分。快速移出又进入时继续复用原解码源。
        if (!dead && active && !interrupted && !doc.hidden) fail()
      }).finally(() => {
        pending = false
        if (dead) return
        if (!active) source.pause()
        else if (interrupted && source.paused) synchronize()
        else schedule()
      })
    }

    function changed() {
      for (const slot of members) if (slot.visible) slot.status()
    }

    function time() {
      if (dead) return
      // 个别宿主对未挂载的媒体不派发呈现回调。时间仍推进时保留真实帧更新。
      if (clock() - lastFrame > 220) paint(clock())
      for (const slot of members) if (slot.visible) slot.progress()
    }

    function startFrame() {
      changed()
      paint(clock())
      schedule()
    }
    function fail() {
      if (dead) return
      for (const slot of [...members]) slot.fallback()
    }
    function destroy() {
      if (dead) return
      dead = true
      feeds.delete(url)
      cancel()
      for (const [name, fn] of events) source.removeEventListener(name, fn)
      source.pause()
      source.removeAttribute('src')
      source.load()
      members.clear()
    }
    const events = [['loadeddata',startFrame],['playing',startFrame],['play',changed],
      ['pause',changed],['timeupdate',time],['durationchange',time],['error',fail]]
    for (const [name, fn] of events) source.addEventListener(name, fn)
    source.src = url
    if (Number.isFinite(start) && start > 0) source.currentTime = start
    return {
      destroy,
      resume() {
        if (dead || !active) return
        synchronize()
        startFrame()
      },
      join(slot) {
        members.add(slot)
        return {
          source,
          update(visible, extent, moving) {
            if (dead || !members.has(slot)) return
            const previous = slot.visible
            slot.moving = moving
            slot.extent = extent
            if (visible !== previous) {
              active += visible ? 1 : -1
              slot.visible = visible
              if (visible) {
                slot.last = -Infinity
                slot.status()
                slot.progress()
              }
              synchronize()
            }
          },
          release() {
            if (!members.delete(slot)) return
            if (slot.visible) active--
            if (!members.size) destroy()
            else if (!active) synchronize()
          },
        }
      },
    }
  }
  return {
    join(url, root, player, listeners, start = 0) {
      if (closed) return null
      const canvas = doc.createElement('canvas')
      const ctx = canvas.getContext?.('2d', {alpha:false})
      if (!ctx?.drawImage) return null
      canvas.className = 'rc-media-preview rc-media-shared'
      canvas.setAttribute('aria-hidden','true')
      let feed = feeds.get(url)
      if (!feed) {
        feed = createFeed(url, start)
        if (!feed) return null
        feeds.set(url,feed)
      }
      const link = feed.join({root,player,canvas,ctx,visible:false,extent:0,last:-Infinity,...listeners})
      return {...link, canvas}
    },
    destroy() {
      closed = true
      doc.removeEventListener?.('visibilitychange', resume)
      for (const feed of feeds.values()) feed.destroy()
    },
  }
}
