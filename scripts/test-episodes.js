const assert = require('node:assert/strict');
const {buildSync} = require('esbuild');
const bundle = buildSync({
  stdin: {contents: 'export * from "./src/lib/episodes"; export * from "./src/lib/cameraLinks";',resolveDir:process.cwd()},
  bundle:true,platform:'node',write:false,
});
const loaded = {exports:{}};
new Function('module',bundle.outputFiles[0].text)(loaded);
const {connection,setConnection,groupMotionEpisodes} = loaded.exports;
const pins = {a:{x:10,y:20,angle:90},b:{x:20,y:20},c:{x:95,y:90},d:{x:40,y:20,angle:270}};
const event = (cameraId,seconds,kind) => ({
  cameraId,cameraName:cameraId,id:String(seconds),timestamp:new Date(seconds*1000).toISOString(),
  objectClasses:kind?[kind]:[],
});
const group = (events,plan=pins)=>groupMotionEpisodes(events,150000,plan);
assert.equal(connection(pins,'a','d'),2);
assert.equal(connection(pins,'a','c'),0);
const events = [event('a',0),event('c',10),event('b',20)];
assert.deepEqual(group(events).map(item=>item.cameraIds),[['a','b'],['c']]);
assert.equal(group(events,{}).length,3);
const blocked = setConnection(pins,'b','a',false);
assert.equal(group(events,blocked).length,3);
assert.equal(group(events,setConnection(blocked,'a','b')).length,2);
assert.equal(group(events.slice(0,2),setConnection(pins,'c','a',true)).length,1);
assert.equal(group([event('a',0,'cat'),event('b',10,'person')]).length,2);
assert.equal(group([event('a',0,'car'),event('b',150,'vehicle')]).length,1);
assert.equal(group([event('a',0),event('b',151)]).length,2);
const entrance = {door:{x:36,y:84,angle:180},drive:{x:68,y:62,angle:90}};
const simultaneous = [event('door',58),event('drive',0)];
assert.equal(group(simultaneous,entrance).length,1);
assert.equal(group(simultaneous,setConnection(entrance,'door','drive',false)).length,2);
assert.equal(group([event('door',61),event('drive',0)],entrance).length,2);
assert.equal(group([event('terrace',0),event('terrace',60),event('terrace',240)]).length,1);
assert.equal(group([event('terrace',0),event('terrace',301)]).length,2);
assert.equal(group(Array.from({length:8},(_,index)=>event('a',index*150))).length,2);
console.log('Spatial episode tests passed');
