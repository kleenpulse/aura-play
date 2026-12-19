const assert = require('node:assert/strict');
const esbuild = require('esbuild');

const result = esbuild.buildSync({ stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
import {aggregateVideoBitrate,prepareVideoDisplay,prepareAudioDisplay,getHeatmapColumnCount,createHeatmapDisplayCache} from './src/components/player/heatmap/heatmapDisplay';
import {resolveHeatmapHoverMetrics} from './src/components/player/heatmap/heatmapHoverUtils';
import {WaveformMemoryCache} from './src/components/player/heatmap/waveformPalette';
import {renderWaveformToCanvas} from './src/components/player/heatmap/waveformDrawer';
import {DEFAULT_HEATMAP_CONFIG,getHeatmapConfig,normalizeHeatmapConfig} from './src/components/player/heatmap/heatmapTypes';
import {TimelineScrubBus,resolveWaveformRenderPosition} from './src/utils/timelineScrubSync';
export {aggregateVideoBitrate,prepareVideoDisplay,prepareAudioDisplay,getHeatmapColumnCount,createHeatmapDisplayCache,resolveHeatmapHoverMetrics,WaveformMemoryCache,renderWaveformToCanvas,DEFAULT_HEATMAP_CONFIG,getHeatmapConfig,normalizeHeatmapConfig,TimelineScrubBus,resolveWaveformRenderPosition};
` }, bundle: true, write: false, platform: 'node', format: 'cjs' });
const compiled = {exports:{}};
new Function('module','exports','require',result.outputFiles[0].text)(compiled,compiled.exports,require);
const {aggregateVideoBitrate,prepareVideoDisplay,prepareAudioDisplay,getHeatmapColumnCount,createHeatmapDisplayCache,resolveHeatmapHoverMetrics,WaveformMemoryCache,renderWaveformToCanvas,DEFAULT_HEATMAP_CONFIG,getHeatmapConfig,normalizeHeatmapConfig,TimelineScrubBus,resolveWaveformRenderPosition}=compiled.exports;
const profile = (rates, duration=rates.length) => ({media_path:'test.mkv',stream_mode:'video_bitrate',track_idx:null,external_track_path:null,duration_sec:duration,step_duration_sec:1,start_time_offset:0,generation_id:1,visual_bins:rates.map(()=>0),metrics:{type:'video_bitrate',payload:{bitrate_kbps:rates,packet_counts:rates.map(()=>24)}}});

assert(Math.abs(aggregateVideoBitrate(profile([100,300],1.5),2,1.5)[0]-500/3)<1e-8,'Partial interval is duration weighted');
const long=profile(Array.from({length:7200},(_,i)=>i%4?100:1000));
assert.equal(prepareVideoDisplay(long,1920,7200).length,512,'Display resolution follows width, independently of source bins');
for(const [width,count] of [[720,192],[1280,341],[1920,512],[2560,683],[3840,1024],[10000,2048]]) {
  assert.equal(getHeatmapColumnCount(width,7200),count);
  assert.equal(getHeatmapColumnCount(width,2048),count,'Audio and video use the same density');
}
assert.equal(getHeatmapColumnCount(NaN,7200),0);
const audio={...profile([0,0]),stream_mode:'audio',metrics:{type:'audio',payload:{rms_db:[0,-60],peak_db:[0,-60]}}};
const expectedAudio=Math.round(((60+10*Math.log10(.5))/60)**.8*255);
assert.deepEqual(prepareAudioDisplay(audio,3,2),[expectedAudio],'Aggregate RMS in the energy domain');
assert.deepEqual(prepareAudioDisplay({...audio,metrics:{type:'audio',payload:{rms_db:[-60,-60],peak_db:[-60,-60]}}},3,2),[0],'Silence remains silent');
const cached=createHeatmapDisplayCache();
assert.strictEqual(cached(long,1920,7200),cached(long,1920,7200),'Playback redraw reuses preparation');
assert.notStrictEqual(cached(long,1920,7200),cached(long,960,7200),'Resize recomputes display resolution');

assert.deepEqual(prepareVideoDisplay(profile([100,1000]),100,2),[45,255],'Balanced is the only scale');
assert.deepEqual(prepareVideoDisplay(profile([0,0]),100,2),[0,0]);
const tail=profile([0,0,0,0,0,0,0,0,0,10,999],10.25);
const hover=resolveHeatmapHoverMetrics({hoverRatio:.93,duration:10.25,response:tail,dataSource:'video_bitrate',mediaInfo:null});
assert.match(hover.metricValue,/10 /,'Hover uses physical seconds, not array percentage');
const lru=new WaveformMemoryCache(128,10,v=>v.length);
lru.set('a',[1,2,3,4]);lru.set('b',[1,2,3,4]);lru.get('a');lru.set('c',[1,2,3,4]);
assert(lru.has('a')&&!lru.has('b')&&lru.has('c'),'Byte budget evicts least recently used data');
lru.set('a',[1]);lru.set('d',[1,2,3,4,5]);assert(lru.has('c'),'Updating entry releases old weight');lru.clear();assert(!lru.has('a'));
let segments=0;
const ctx=new Proxy({}, {get:(_,key)=>key==='bezierCurveTo'?()=>segments++:key==='createLinearGradient'?()=>({addColorStop(){}}):()=>{},set:()=>true});
renderWaveformToCanvas(ctx,{width:200,height:34,dpr:1},[255],.1,.5,null,{accentColor:'#aabbcc',accentRgb:'170,187,204'},{...DEFAULT_HEATMAP_CONFIG,dataSource:'video_bitrate',style:'spline'});
assert(segments>0,'Single-bin short video renders a full spline segment');
for(const style of ['bars','spline','blocks','area','steps','dots']) {
  assert.equal(normalizeHeatmapConfig({style}).style,style,'Every style survives settings validation');
  for(const height of [16,34,36]) {
    renderWaveformToCanvas(ctx,{width:1920,height,dpr:1.25},[0,128,255],1,2,null,{accentColor:'#aabbcc',accentRgb:'170,187,204'},{...DEFAULT_HEATMAP_CONFIG,dataSource:'video_bitrate',style});
  }
}
global.localStorage={getItem:()=>null};
assert.equal(getHeatmapConfig().enabled,false,'Fresh default is off');
assert.equal(DEFAULT_HEATMAP_CONFIG.enabled,false);
const normalized=normalizeHeatmapConfig({bitrateScale:'linear',showCrestLine:true,height:48,enabled:true});
assert.equal(normalized.height,36);assert.equal(normalized.enabled,true);
assert(!('bitrateScale' in normalized)&&!('showCrestLine' in normalized),'Retired fields discarded');
assert.equal(normalizeHeatmapConfig({style:'mirrored'}).style,'steps','Retired mirrored setting migrates to its replacement');
for(const height of [16,24,36])assert.equal(normalizeHeatmapConfig({height,_schemaVersion:3}).height,height);
const oldCached=cached(long,1920,7200);cached(null,0,0);assert.notStrictEqual(oldCached,cached(long,1920,7200),'Clear releases retained preparation');

// Проверка синхронизации скраббинга таймлайна и тепловой карты
const scrubBus = new TimelineScrubBus();
const scrubEvents = [];
const unsub = scrubBus.subscribe((s) => scrubEvents.push(s));
assert.deepEqual(resolveWaveformRenderPosition(12, 100, scrubBus.getSnapshot()), { position: 12, duration: 100 });
scrubBus.update(45, 0.45, 100);
assert.equal(scrubEvents.length, 1);
assert.equal(scrubBus.getSnapshot().active, true);
assert.deepEqual(resolveWaveformRenderPosition(12, 100, scrubBus.getSnapshot()), { position: 45, duration: 100 });
// Совпадение по ratio при небольшом расхождении длительностей
assert.deepEqual(resolveWaveformRenderPosition(12, 100.5, scrubBus.getSnapshot()), { position: 0.45 * 100.5, duration: 100.5 });
// Фиксация цели после отпускания мыши (удержание до подтверждения React / TTL)
scrubBus.commit(72, 0.72, 100, 1000);
assert.equal(scrubBus.getSnapshot().active, false);
assert.equal(scrubBus.getSnapshot().committed, true);
assert.deepEqual(resolveWaveformRenderPosition(12, 100, scrubBus.getSnapshot(), 1050), { position: 72, duration: 100 });
assert.deepEqual(resolveWaveformRenderPosition(12, 100, scrubBus.getSnapshot(), 1300), { position: 12, duration: 100 });
scrubBus.acknowledgeCommit();
assert.equal(scrubBus.getSnapshot().committed, false);
assert.deepEqual(resolveWaveformRenderPosition(72, 100, scrubBus.getSnapshot(), 1050), { position: 72, duration: 100 });
// Отмена перетаскивания сразу сбрасывает оверрайд
scrubBus.update(30, 0.3, 100);
scrubBus.cancel();
assert.deepEqual(resolveWaveformRenderPosition(12, 100, scrubBus.getSnapshot()), { position: 12, duration: 100 });
unsub();

console.log('PASS balanced aggregation, partial intervals, display density/cache release, hover timing, memory budget, single-bin spline, defaults and retired config fields, timeline scrub sync');

// Load the real menu module again and again against the same portable file and local cache.
// A saved menu stays as the user left it: the default applies only to a new or reset menu,
// and an entry is dropped only when it is not a real item.
async function checkMenuPersistence() {
  const vm = require('node:vm');
  const menuBundle = esbuild.buildSync({entryPoints:['src/utils/contextMenuLayout.ts'],bundle:true,write:false,platform:'node',format:'cjs',external:['@tauri-apps/api/core']}).outputFiles[0].text;
  const storage = new Map();
  let disk = '';
  let failSave = false;
  const load = () => {
    const context = {module:{exports:{}},console,Event,localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},require:()=>({invoke:async(command,args)=>{
      if(command==='get_context_menu_layout')return disk;
      if(command==='save_context_menu_layout'){if(failSave)throw new Error('save failed');disk=args.layoutJson;}
    }})};
    vm.runInNewContext(menuBundle,context);
    context.window={dispatchEvent(){}};
    return context.module.exports;
  };
  // Layouts come out of another realm, so they are compared as text.
  const same=(actual,expected,message)=>assert.equal(JSON.stringify(actual),JSON.stringify(expected),message);
  const hasHeatmap=layout=>layout.some(e=>e.id==='heatmap');
  let menu=load();
  assert(!hasHeatmap(menu.DEFAULT_LAYOUT),'A new menu has no heatmap entry');
  const defaults=JSON.parse(JSON.stringify(menu.DEFAULT_LAYOUT));
  const withHeatmap=[...defaults.slice(0,-1),{type:'item',id:'heatmap'},defaults.at(-1)];
  disk=JSON.stringify(withHeatmap);
  storage.set('l-mpv-context-menu-layout',disk);
  same(menu.getSavedLayout(),withHeatmap,'Synchronous cache keeps a saved heatmap entry');
  same(await menu.initLayoutFromBackend(),withHeatmap,'Backend keeps a saved heatmap entry');
  assert.equal(disk,JSON.stringify(withHeatmap),'A valid saved menu is not rewritten');
  menu=load();
  same(await menu.initLayoutFromBackend(),withHeatmap,'A saved entry survives a module restart');
  storage.clear();disk=JSON.stringify([...withHeatmap,{type:'item',id:'no_such_item'},null]);menu=load();
  same(await menu.initLayoutFromBackend(),withHeatmap,'Unknown entries are dropped and real ones kept');
  same(JSON.parse(disk),withHeatmap,'The repair is written back to the portable file');
  menu=load();
  same(await menu.initLayoutFromBackend(),withHeatmap,'The repair survives a module restart');
  const reversed=[...withHeatmap].reverse();
  storage.clear();disk=JSON.stringify(reversed);menu=load();
  same(await menu.initLayoutFromBackend(),reversed,'Custom ordering remains unchanged');
  storage.clear();disk=JSON.stringify([{type:'divider'}]);menu=load();
  same(await menu.initLayoutFromBackend(),defaults,'A menu with no items falls back to the default');
  // A menu saved before pin, screenshot and Ghosts left the control bar gets the three entries, once.
  const old=[{type:'item',id:'open_file'},{type:'item',id:'settings'}];
  storage.clear();disk=JSON.stringify(old);menu=load();
  const moved=await menu.initLayoutFromBackend();
  for(const id of ['always_on_top','screenshot','ghosts'])assert(moved.some(e=>e.id===id),`A menu from before the move gets ${id}`);
  same(JSON.parse(disk),moved,'The moved entries are written back to the portable file');
  disk=JSON.stringify(old);menu=load();
  same(await menu.initLayoutFromBackend(),old,'Moved entries the viewer removed stay removed');
  // A save that fails does not use the move up: the next start offers the entries again.
  const logError=console.error;
  storage.clear();disk=JSON.stringify(old);failSave=true;console.error=()=>{};menu=load();
  await menu.initLayoutFromBackend();
  console.error=logError;failSave=false;menu=load();
  assert((await menu.initLayoutFromBackend()).some(e=>e.id==='ghosts'),'A failed save leaves the move to be tried again');
  same(JSON.parse(disk).filter(e=>e.id==='ghosts').length,1,'The retried move is written to the portable file');
  console.log('PASS context menu keeps saved entries across restart, repairs unknown ones and preserves custom layouts');
}
checkMenuPersistence().catch(error=>{console.error(error);process.exitCode=1;});
