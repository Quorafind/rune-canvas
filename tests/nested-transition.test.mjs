import test from 'node:test'
import assert from 'node:assert/strict'
import {nestingFrames} from '../web/nested.js'

test('进入动画起点与不同宽高比、不同分栏位置的子画布可见框完全一致',()=>{
  const wrapper={left:343,top:78,width:1576,height:954}
  for(const area of [
    {left:503,top:163,width:360,height:460},
    {left:1001,top:456,width:650,height:128},
    {left:232,top:47,width:2240,height:910}
  ]){
    const [first,last]=nestingFrames(area,wrapper,wrapper.width,wrapper.height)
    const [dx,dy,k]=first.transform.match(/-?\d*\.?\d+(?:e-?\d+)?(?=px|\)$)/g).map(Number)
    const [qy,qx]=first.clipPath.match(/[\d.]+(?=px)/g).map(Number)
    assert.ok(Math.abs(k*qx+dx+wrapper.left-area.left)<1e-5)
    assert.ok(Math.abs(k*qy+dy+wrapper.top-area.top)<1e-5)
    assert.ok(Math.abs(k*(wrapper.width-2*qx)-area.width)<1e-5)
    assert.ok(Math.abs(k*(wrapper.height-2*qy)-area.height)<1e-5)
    assert.equal(last.transform,'translate3d(0px,0px,0) scale(1)')
    assert.ok(!('opacity' in first)&&!('opacity' in last))
  }
  assert.equal(nestingFrames({width:0},wrapper,1200,600),null)
})
