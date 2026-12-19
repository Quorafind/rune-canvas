import {initSync} from '../../web/generated/bindings.js'
import {runJob} from './jobs.js'

// 首条消息装载宿主已经编译好的模块，后续请求复用同一个 WASM 实例。
self.onmessage = ({data}) => {
  if (data.module) {
    initSync({module: data.module})
    return
  }
  const {id, op, args} = data
  try {
    const value = runJob(op, args)
    if (value instanceof Float64Array) self.postMessage({id,value},[value.buffer])
    else self.postMessage({id, value})
  } catch (error) {
    self.postMessage({id, error: String(error)})
  }
}
