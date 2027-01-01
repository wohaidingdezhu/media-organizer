// Shared cards and detail navigation. Browsing does not modify original media.
// Reuse locale setup across comparisons, including same-date camera imports.
const centerNameCompare=new Intl.Collator('zh-CN',{numeric:true}).compare;
function centerYear(item){const value=String(item.metadata.year||item.metadata.date_original||item.metadata.date||item.metadata.date_taken||'');return /^\d{4}(?:$|[-:/ ])/.test(value)?value.slice(0,4):'';}
function centerFolderIds(directories,path,recursive=false){
  const ids=new Set(),visited=new Set(),pending=[path];
  while(pending.length){const key=pending.pop(),node=directories[key];if(!node||visited.has(key))continue;visited.add(key);for(const id of node.ids)ids.add(id);if(recursive)for(const child of node.children)pending.push(child);}return ids;
}
function centerFolderHasMatch(directories,path,matching){
  const visited=new Set(),pending=[path];
  while(pending.length){const key=pending.pop(),node=directories[key];if(!node||visited.has(key))continue;visited.add(key);for(const id of node.ids)if(matching.has(id))return true;for(const child of node.children)pending.push(child);}
  return false;
}
function centerMatches(item,terms,cache){
  if(!terms.length)return true;
  let text=cache?.texts.get(item);
  if(text===undefined){
    text=[item.title,...item.files.map(file=>file.path),...item.tags,JSON.stringify(item.metadata),item.personal.note].join(' ').normalize('NFC').toLocaleLowerCase();
    if(cache&&cache.characters+text.length<=8*1024*1024){
      cache.texts.set(item,text);
      cache.characters+=text.length;
    }
  }
  return terms.every(term=>text.includes(term));
}
function centerDuration(seconds){if(!Number.isFinite(seconds)||seconds<=0)return '时长未知';const total=Math.max(1,Math.round(seconds)),h=Math.floor(total/3600),m=Math.floor(total%3600/60),sec=String(total%60).padStart(2,'0');return h?h+':'+String(m).padStart(2,'0')+':'+sec:m+':'+sec;}
function centerVideoText(file){const v=file.video||{};return centerDuration(v.duration_seconds)+' · '+(v.width&&v.height?v.width+' × '+v.height:'尺寸未知');}
function centerVideoMatch(file,duration,resolution){const v=file.video||{},d=v.duration_seconds,edge=Math.min(v.width||0,v.height||0),known=Number.isFinite(d)&&d>0;
  return (!duration||(duration==='unknown'?!known:known&&(duration==='short'?d<600:duration==='medium'?d>=600&&d<3600:duration==='long'?d>=3600:false)))&&(!resolution||(resolution==='unknown'?!edge:resolution==='uhd'?edge>=2160:resolution==='fhd'?edge>=1080&&edge<2160:resolution==='hd'?edge>=720&&edge<1080:resolution==='sd'?edge>0&&edge<720:false));
}
function centerFilter(items,{view='home',query='',global=false,kind='',tag='',ids=null,folder='',order='recent',year='',genre='',duration='',resolution='',searchCache}={}){
  const q=query.normalize('NFC').toLocaleLowerCase().match(/\S+/g)||[];
  const rows=items.filter(item=>(!kind||item.kind===kind)&&(!tag||item.tags.includes(tag))&&(!ids||ids.has(item.id))&&(!folder||item.folder===folder)&&(!year||centerYear(item)===year)&&(!genre||(item.metadata.genres||[]).includes(genre))&&
    (global?true:view==='movies'?item.kind==='movie':view==='videos'?item.kind==='video':view==='photos'?item.kind==='photo':view==='favorites'?item.favorite:true)&&
    (!(duration||resolution)||item.kind!=='photo'&&item.files.some(file=>centerVideoMatch(file,duration,resolution)))&&centerMatches(item,q,searchCache));
  const name=(a,b)=>centerNameCompare(a.title,b.title)||a.id.localeCompare(b.id);
  return rows.sort((a,b)=>order==='name'?name(a,b):order==='size'?b.bytes-a.bytes||name(a,b):order==='oldest'?a.mtime-b.mtime||name(a,b):b.mtime-a.mtime||name(a,b));
}
function centerTimelineOrder(rows,order='recent'){
  return [...rows].sort((a,b)=>{const first=a.metadata.timeline_month||'',second=b.metadata.timeline_month||'';if(!first||!second)return first?-1:second?1:0;return order==='oldest'?first.localeCompare(second):second.localeCompare(first);});
}
function centerReviewGroups(review,{mode='exact',query='',kind='',year='',genre='',order='recent',duration='',resolution='',owners=new Map()}={}){
  const q=query.normalize('NFC').toLocaleLowerCase().match(/\S+/g)||[];
  const rows=(review?.[mode]||[]).filter(group=>group.files.some(file=>{const owner=owners.get(file.owner);return (!(duration||resolution)||file.kind!=='photo'&&centerVideoMatch(file,duration,resolution))&&(!kind||file.media_kind===kind)&&(!year||centerYear(file)===year)&&(!genre||(file.metadata.genres||[]).includes(genre))&&centerMatches({title:owner?.title||file.name,files:[file],tags:owner?.tags||[],metadata:file.metadata||{},personal:owner?.personal||{note:''}},q);}));
  const name=(a,b)=>centerNameCompare(a.files[0]?.name||'',b.files[0]?.name||'')||(a.files[0]?.id||'').localeCompare(b.files[0]?.id||'');
  // Compute each group's sort key once; repeated full-group reductions during
  // sorting become costly when a large library contains many duplicate copies.
  const keys=new Map();
  const value=group=>{if(!keys.has(group)){const raw=group.files.reduce((current,file)=>order==='oldest'?Math.min(current,file.mtime||0):Math.max(current,(['size','reclaim'].includes(order)?file.bytes:file.mtime)||0),order==='oldest'?Infinity:0);keys.set(group,order==='reclaim'?raw*Math.max(0,group.files.length-1):raw);}return keys.get(group);};
  return rows.sort((a,b)=>order==='name'?name(a,b):order==='oldest'?value(a)-value(b)||name(a,b):value(b)-value(a)||name(a,b));
}
function centerMediaIds(items){return [...new Set(items.flatMap(item=>item.files.map(file=>file.id)))];}
function centerArt(path){return typeof path==='string'&&/^(previews|covers|stills)\/[A-Za-z0-9_-]+\.png$/.test(path)?path:'';}
if(typeof module!=='undefined'&&module.exports)module.exports={centerTimelineOrder,centerFilter,centerMediaIds,centerArt,centerYear,centerFolderIds,centerReviewGroups,centerDuration,centerVideoText,centerVideoMatch};
if(typeof document!=='undefined'){
if(window.parent!==window)document.body.classList.add('embedded-center');
const $=id=>document.getElementById(id),make=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;};
const titles={home:'媒体中心',movies:'电影',videos:'视频',photos:'照片',collections:'相册与合集',favorites:'收藏',tags:'标签与分类',resources:'资源管理',review:'重复与相似'};
let previewRecords=new Map();
let searchCache,submittedQuery='',reviewSpaceSort=false;
let catalog=null,byId=new Map(),mediaAccess={ids_by_path:{},available:false},view='home',page=0,manage=false,busy=false,selected=new Set(),visible=[],pageItems=[],album='',collection='',tag='',editingCollection='',detailSequence=[],detailIndex=0,loadTicket=0,loadsInFlight=0,directory='',folderPage=0,reviewMode='exact',showDismissedSimilar=false,byFile=new Map(),reviewSelected=new Set(),reviewInitialized=false,reviewFeedback='',centerOperationTimer=null,centerStale=false,detailBindings=null,detailEpoch=0,collectionEpoch=0,detailOriginKey='',availabilityPending=false,availabilityPolling=false,centerStatusBase='';
const size=value=>value>=1073741824?(value/1073741824).toFixed(1)+' GB':value>=1048576?(value/1048576).toFixed(1)+' MB':(value/1024).toFixed(0)+' KB';
const labels={movie:'电影',video:'视频',photo:'照片'};
const galleryPageSize=48; // Full rows in common 2-, 3-, 4- and 6-column layouts.
function message(value,kind='error'){const node=$('center-error');node.textContent=value||'';node.className='notice'+(value&&kind==='success'?' success':'');node.setAttribute('role',value&&kind==='success'?'status':'alert');}
function globalSearch(){return !!submittedQuery&&$('search-scope').value==='all';}
async function request(path,body){const response=await fetch(path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const result=await response.json();if(!response.ok){const error=Error(result.error||'操作未完成');error.status=response.status;throw error;}return result;}
let operationRefreshPending=false;
let scanRefreshPending=false,scanPolling=false;
function autoRefreshSafe(operationsDone=false){const active=document.activeElement;return !busy&&!manage&&!selected.size&&!reviewSelected.size&&(operationsDone||!catalog?.operation_state?.running)&&!document.querySelector?.('dialog[open]')&&!$('media-detail').open&&!$('collection-form').open&&!(active&&(active.isContentEditable||['INPUT','TEXTAREA','SELECT'].includes(active.tagName)))&&document.visibilityState!=='hidden';}
function availabilityNotice(){const base=operationRefreshPending?centerStatusBase.replace('文件操作正在进行，状态将自动更新。',''):centerStatusBase;const text=[base,operationRefreshPending?(catalog?.operation_state?.warnings?.length?'操作记录待核对，已暂停清理；当前选择与编辑已保留，请刷新后核对。':'批次状态有待刷新；当前选择与编辑已保留，可点击刷新页面核对结果。'):'',scanRefreshPending?'扫描有新结果；当前选择、编辑和预览会保留，操作结束后自动更新。':'',availabilityPending?'检测到媒体文件变化；当前选择或编辑会保留，完成后将自动更新列表。':''].filter(Boolean).join(' ');$('center-status').hidden=!text;$('center-status').textContent=text;}
async function load(automatic=false,operationsDone=false,scanUpdate=false){
  clearTimeout(centerOperationTimer);const ticket=++loadTicket;loadsInFlight++;
  try{const data=await request('api/center'),access=data.media_access||await request('api/media');if(ticket!==loadTicket)return null;if(automatic===true&&!autoRefreshSafe(operationsDone)){if(!scanUpdate)availabilityPending=true;if(operationsDone){operationRefreshPending=true;centerOperationTimer=setTimeout(pollOperations,1500);}availabilityNotice();return null;}
    centerStale=false;availabilityPending=false;operationRefreshPending=false;scanRefreshPending=false;catalog=data;previewRecords=new Map();
    // Searchable fields stay fixed within a catalog load. A refresh replaces them.
    searchCache={texts:new WeakMap(),characters:0};
    const indexPreview=(id,record)=>{if(!previewRecords.has(id))previewRecords.set(id,new Set());previewRecords.get(id).add(record);};
    for(const item of data.items)for(const file of item.files)indexPreview(file.id,item);
    for(const key of ['exact','similar','dismissed_similar'])for(const group of data.review?.[key]||[])for(const file of group.files)indexPreview(file.id,file);
    byId=new Map(data.items.map(item=>[item.id,item]));byFile=new Map(data.items.flatMap(item=>item.files.map(file=>[file.id,{...file,kind:item.kind}])));mediaAccess=data.media_access||access;for(const id of reviewSelected)if(!byFile.has(id))reviewSelected.delete(id);
    if(directory&&!data.directories?.[directory])directory='';fillFilters();for(const id of selected)if(!byId.has(id))selected.delete(id);
    const scroll=[window.scrollX||0,window.scrollY||0];message();render();if(typeof window.scrollTo==='function')window.scrollTo(...scroll);
    if($('media-detail').open){const current=detailSequence[detailIndex]?.id;detailSequence=detailSequence.map(item=>byId.get(item.id)).filter(Boolean);detailIndex=detailSequence.findIndex(item=>item.id===current);if(detailIndex<0)$('media-detail').close();else refreshDetail(current);}
    if(data.operation_state?.running)centerOperationTimer=setTimeout(pollOperations,1000);return true;
  }catch(error){if(ticket===loadTicket){if(automatic===true){if(!scanUpdate)availabilityPending=true;if(operationsDone){operationRefreshPending=true;centerOperationTimer=setTimeout(pollOperations,3000);}availabilityNotice();return false;}centerStale=true;if(catalog)render();message(error.message);$('center-subtitle').textContent='资料库暂时无法读取，请点击刷新重试。';if(catalog?.operation_state?.running)centerOperationTimer=setTimeout(pollOperations,3000);return false;}return null;}finally{loadsInFlight--;}
}
async function pollOperations(){
  const ticket=loadTicket;
  try{
    const state=await request('api/operations');if(ticket!==loadTicket)return;
    if(!Array.isArray(state.jobs)||!Array.isArray(state.warnings))throw Error('操作记录无法读取');
    if(catalog?.operation_state)catalog.operation_state.warnings=state.warnings;
    if(state.jobs.some(job=>['running','external_running'].includes(job.status)))return;
    if(!loadsInFlight&&autoRefreshSafe(true)){await load(true,true);return;}
    operationRefreshPending=true;availabilityNotice();
  }catch(_error){if(ticket===loadTicket){operationRefreshPending=true;availabilityNotice();}}
  finally{if(ticket===loadTicket&&(catalog?.operation_state?.running||operationRefreshPending))centerOperationTimer=setTimeout(pollOperations,1500);}
}
async function pollAvailability(){
  if(availabilityPolling||loadsInFlight||!catalog||document.visibilityState==='hidden')return;availabilityPolling=true;const ticket=loadTicket;
  try{const state=await request('api/media/availability');if(ticket!==loadTicket||!Number.isInteger(state.revision)||!Number.isInteger(catalog.availability_revision))return;
    if(state.revision===catalog.availability_revision){if(availabilityPending){availabilityPending=false;availabilityNotice();}return;}
    if(loadsInFlight||!autoRefreshSafe()){if(!availabilityPending){availabilityPending=true;availabilityNotice();}return;}
    await load(true);
  }catch(_error){/* A temporary monitor failure must not interrupt browsing. */}finally{availabilityPolling=false;}
}
if(typeof setInterval==='function')setInterval(pollAvailability,10000);
async function pollScan(){
  if(scanPolling||loadsInFlight||!catalog?.unified_library||document.visibilityState==='hidden')return;
  scanPolling=true;const ticket=loadTicket;
  try{const state=await request('api/scan');if(ticket!==loadTicket||typeof state.revision!=='string')return;
    if(state.revision===(catalog.scan_revision||'')){
      if(scanRefreshPending){scanRefreshPending=false;availabilityNotice();}
      return;
    }
    if(!scanRefreshPending){scanRefreshPending=true;availabilityNotice();}
    if(!loadsInFlight&&autoRefreshSafe())await load(true,false,true);
  }catch(_error){/* Retain the current view and retry on the next bounded poll. */}finally{scanPolling=false;}
}
if(typeof setInterval==='function')setInterval(pollScan,3000);
function canTrash(ids){return !busy&&!centerStale&&mediaAccess.available&&!catalog?.restored&&!catalog?.operation_state?.running&&!catalog?.operation_state?.warnings?.length&&ids.length>0&&ids.length<=200&&ids.every(id=>{const file=byFile.get(id);return file&&mediaAccess.ids_by_path[file.path]===id;});}
function openFileReview(action,ids,summary='',onReview){
  if(busy)return;if(action==='delete'&&!canTrash(ids))return;if(action==='delete'&&$('media-detail').open)$('media-detail').close();
  if(action==='compare'&&(ids.length!==2||ids.some(id=>byFile.get(id)?.kind!=='photo')))return;
  reportActionOpen(action,ids,load,{summary,onReview,idsByPath:mediaAccess.ids_by_path});
}
const pendingMediaActions=new Set();
function canOpenFile(file,action='open'){return !busy&&!centerStale&&mediaAccess.available&&!catalog.restored&&mediaAccess.ids_by_path[file.path]===file.id&&!pendingMediaActions.has(action+':'+file.id);}
async function performMediaAction(item,file,action='open'){
  if(!canOpenFile(file,action))return;
  const key=action+':'+file.id,context=detailContext();pendingMediaActions.add(key);syncAvailability();
  const notice=text=>{message(text);detailNotice(context,'detail-status',text);};
  try{
    await request('api/media/action',{id:file.id,action});
    if(action==='open'){
      try{await request('api/center',{action:'recent',id:item.id});}
      catch(error){notice('已打开，最近记录未保存：'+error.message);return;}
      if(await load()===false)notice('已打开，资料库刷新失败，请稍后刷新。');
    }
  }catch(error){notice(error.message);}
  finally{pendingMediaActions.delete(key);syncAvailability();}
}
function openOriginal(item,file){return performMediaAction(item,file);}
function detailContext(){return {id:detailSequence[detailIndex]?.id,epoch:detailEpoch};}
function currentDetail(context){return $('media-detail').open&&context.epoch===detailEpoch&&detailSequence[detailIndex]?.id===context.id;}
function detailNotice(context,node,text){if(currentDetail(context))$(node).textContent=text;}
async function reloadAfterSave(context){const refreshed=await load();if(refreshed)return true;if(refreshed===null)return false;const text='修改已保存，但资料库刷新失败，请刷新后核对。';message(text);detailNotice(context,'detail-status',text);return false;}
async function update(payload,onSaved=null){const context=detailContext();if(busy)return false;busy=true;syncSelection();$('detail-feedback').textContent=$('detail-status').textContent='';try{const saved=await request('api/center',payload);if(onSaved)onSaved(saved);return await reloadAfterSave(context);}catch(error){message(error.message);detailNotice(context,'detail-status',error.message);return false;}finally{busy=false;syncSelection();}}
let previewObserver=null,previewQueue=[],previewWorking=false,previewDone=0,previewFailed=0,previewTotal=0;
const previewWork=new Map();
function previewStatus(){const jobs=[...previewWork.values()];previewTotal=jobs.length;previewDone=jobs.filter(job=>job.state!=='queued').length;previewFailed=jobs.filter(job=>job.state==='failed').length;const active=previewWorking||previewQueue.length;const label=$('preview-progress-label'),meter=$('preview-progress');label.hidden=meter.hidden=!previewTotal;label.textContent=active?'正在补充预览 '+previewDone+'/'+previewTotal+'（'+Math.floor(previewDone*100/previewTotal)+'%）':'预览处理完成 '+previewDone+'/'+previewTotal+(previewFailed?' · '+previewFailed+' 项未生成，可点击补预览重试':'');const warning=jobs.find(job=>job.warning)?.warning;if(warning)label.textContent+=' · '+warning;meter.value=previewTotal?previewDone*100/previewTotal:0;}
function previewFile(item){return item.files?.[0]||byFile.get(item.id);}
function previewAllowed(item){const file=previewFile(item);return file&&mediaAccess.available&&!catalog.restored&&mediaAccess.ids_by_path[file.path]===file.id;}
function previewUnavailable(item){if(previewFile(item)?.browse_only)return '扫描处理中或备份记录：清单可浏览，完成核对后才能操作';return catalog.restored?'备份中没有预览，需重新扫描本机原文件':!mediaAccess.available?'原文件暂时无法访问，请检查磁盘连接后刷新':'原文件不在当前可访问列表，请重新扫描来源目录';}
function setPreviewMessage(parent,text){parent.reactArtwork({message:text});}
function previewControl(parent,state){parent.reactRepair?.(state);}
function queuePreview(item,parent,manual=false){
  if(!previewAllowed(item))return Promise.resolve(false);
  const file=previewFile(item);let job=previewWork.get(file.id);
  if(job?.state==='done'){setPreviewArt({...item,preview:job.preview},parent);previewControl(parent,'done');return Promise.resolve(true);}
  if(job?.state==='failed'&&!manual){setPreviewMessage(parent,'预览未生成：'+job.error);previewControl(parent,'failed');return Promise.resolve(false);}
  if(!job||job.state==='failed'){
    job={id:file.id,state:'queued',targets:[]};job.promise=new Promise(resolve=>{job.resolve=resolve;});previewWork.set(file.id,job);if(manual)previewQueue.unshift(job);else previewQueue.push(job);
  }
  if(!job.targets.some(target=>target.parent===parent))job.targets.push({item,parent});
  previewControl(parent,'queued');setPreviewMessage(parent,'正在排队生成预览…');previewStatus();runPreviewQueue();return job.promise;
}
function observePreview(item,parent){
  if(!previewAllowed(item)){if(parent.previewFallback?.())return;setPreviewMessage(parent,previewUnavailable(item));return;}
  if(previewFile(item)?.auto_preview===false||catalog.preview_policy?.[item.kind==='photo'?'images':'videos']===false){if(parent.previewFallback?.())return;setPreviewMessage(parent,'本次未启用解析，可点击补预览单独生成');return;}
  const previous=previewWork.get(previewFile(item).id);if(previous?.state==='failed'){if(parent.previewFallback?.())return;setPreviewMessage(parent,'预览未生成：'+previous.error);previewControl(parent,'failed');return;}
  if(typeof IntersectionObserver==='undefined'){Promise.resolve().then(()=>{if(parent.isConnected!==false)queuePreview(item,parent);});return;}
  if(!previewObserver)previewObserver=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){previewObserver.unobserve(entry.target);entry.target.previewObserved=false;if(entry.target.isConnected!==false)entry.target.previewEnqueue?.();}},{rootMargin:'160px'});
  parent.previewEnqueue=()=>queuePreview(item,parent);parent.previewObserved=true;previewObserver.observe(parent);
}
async function requestPreview(id){
  for(let attempt=0;attempt<2;attempt++){
    try{return await request('api/media/cover',{id});}
    catch(error){const temporary=error.name==='TypeError'||error.status>=500||error.message==='正在补充另一张预览，请稍候再试';if(!temporary||attempt)throw error;await new Promise(resolve=>setTimeout(resolve,500));}
  }
}
async function runPreviewQueue(){
  if(previewWorking)return;previewWorking=true;
  try{while(previewQueue.length){
    const job=previewQueue.shift();job.targets=job.targets.filter(target=>target.parent.isConnected!==false);
    // Navigation may remove a queued card before decoding starts. Leave it
    // eligible for a later visit and spend decoding time on the current page.
    if(!job.targets.length){previewWork.delete(job.id);job.resolve(false);previewStatus();continue;}
    previewStatus();
    try{
      const result=await requestPreview(job.id);if(!centerArt(result.preview))throw Error('预览地址无效');job.state='done';job.preview=result.preview;job.warning=typeof result.warning==='string'?result.warning:'';
      // Rebuilt on each accepted catalog load: update only current records for
      // this file, including overlapping review groups and multipart movies.
      for(const record of previewRecords.get(job.id)||[]){record.preview=result.preview;delete record.preview_status;}
      for(const target of job.targets)if(target.parent.isConnected!==false){setPreviewArt({...target.item,preview:result.preview},target.parent);previewControl(target.parent,'done');}
      if(detailBindings&&job.targets.some(target=>target.parent===detailBindings.art))detailBindings.preview=result.preview;
      job.resolve(true);
    }catch(error){job.state='failed';job.error=error.message;for(const target of job.targets)if(target.parent.isConnected!==false){if(target.parent.previewFallback?.())continue;setPreviewMessage(target.parent,'预览未生成：'+error.message);previewControl(target.parent,'failed');}job.resolve(false);}
    finally{job.targets=[];previewStatus();}
  }}finally{previewWorking=false;previewStatus();}
}
function handleImageError(item,parent){
  const file=previewFile(item),job=file&&previewWork.get(file.id);
  const wasDone=job?.state==='done';if(wasDone){job.state='failed';job.error='预览文件不可读取，可点击重试';previewStatus();}
  if(parent.previewFallback?.())return;
  previewControl(parent,'failed');
  if(wasDone){setPreviewMessage(parent,job.error);return;}
  setPreviewMessage(parent,'预览缺失，正在准备补充…');observePreview({...item,preview:''},parent);
}
function setPreviewArt(item,parent){
  const art=centerArt(item.preview);
  if(!art){
    setPreviewMessage(parent,catalog.restored?'备份中没有预览，需重新扫描本机原文件':'滚动到这里会自动补充预览');
    observePreview(item,parent);
    return;
  }
  parent.reactArtwork({source:art,onError:()=>handleImageError(item,parent)});
}
function button(label,handler,cls=''){const node=make('button',cls,label);node.type='button';node.onclick=handler;return node;}

const reactMediaViews = [];
function clearReactMediaViews() {
  for (const gallery of reactMediaViews.splice(0)) gallery.dispose();
}
function selectGalleryItem(item, checked) {
  if (busy) return;
  if (checked && selected.size >= 200 && !selected.has(item.id)) {
    message('一次最多选择200项，请分批处理。');
    return;
  }
  if (checked) selected.add(item.id);
  else selected.delete(item.id);
  syncSelection();
}
function previewEntry(item, invalidate) {
  const label = item.kind === 'photo' ? '补预览' : '补封面';
  const entry = {
    artwork: {},
    repair: {label, hidden: !!item.preview, disabled: !previewAllowed(item)},
    attachCover(element) {
      entry.cover = element;
      if (!element) return;
      element.reactArtwork = artwork => {
        entry.artwork = {...artwork, repaired: entry.artwork.repaired};
        invalidate();
      };
      element.reactRepair = state => {
        entry.repair = {label: state === 'queued' ? '正在生成…' : state === 'failed' ? '重试补预览' : label,
          hidden: state === 'done', disabled: !previewAllowed(item) || state === 'queued'};
        if (state === 'done') entry.artwork = {...entry.artwork, repaired: true};
        invalidate();
      };
    },
    repairPreview() {
      if (entry.cover) return queuePreview(item, entry.cover, true);
    },
    initPreview() {
      setPreviewArt(item, entry.cover);
      const state = previewWork.get(previewFile(item)?.id)?.state;
      if (state && (!item.preview || state === 'failed' || state === 'queued')) previewControl(entry.cover, state);
    },
  };
  return entry;
}
function galleryEntry(item, invalidate) {
  const video = item.kind !== 'photo';
  const path = submittedQuery ? item.files[0]?.path || item.folder : '';
  const parts = path.split(/[\\/]/).filter(Boolean);
  const lengthNote = item.files.length > 1 ? ' 等 ' + item.files.length + ' 个文件' : '';
  const meta = item.kind === 'movie'
    ? [item.metadata.year, ...(item.metadata.genres || []).slice(0, 2)].filter(Boolean).join(' · ')
    : video ? labels[item.kind] + ' · ' + size(item.bytes)
      : String(item.metadata.date_original || item.metadata.date || item.metadata.date_taken || '');
  return Object.assign(previewEntry(item, invalidate), {
    item,
    meta: meta || sourceFolder(item.folder),
    coverLabel: '查看' + labels[item.kind] + ' ' + item.title + (path ? ' · ' + path : ''),
    search: path ? {text: (parts.length > 4 ? '…/' + parts.slice(-4).join('/') : path) + lengthNote,
      title: item.files.map(file => file.path).join('\n')} : null,
    videoInfo: item.files.length === 1 ? centerVideoText(item.files[0]) : item.files.length + ' 个视频文件 · 详情查看各版本 / 分段',
    ids: centerMediaIds([item]),
  });
}
function showRows(rows, parent, kind = '') {
  const wall = make('div', 'wall' + (kind === 'photo' ? ' photo-wall' : kind === 'video' ? ' video-wall' : ''));
  const root = mountCenterGallery(wall);
  const ui = {selected, manage, busy, openDetail, canOpenFile, canTrash, openOriginal, select: selectGalleryItem,
    favorite: item => update({action:'favorite',id:item.id,value:!item.favorite}),
    trash: ids => openFileReview('delete',ids)};
  let initializing = true;
  const entries = rows.map(item => galleryEntry(item, () => {if (!initializing) paint();}));
  function paint() {
    Object.assign(ui, {selected, manage, busy});
    root.render(entries, ui);
  }
  reactMediaViews.push({paint, dispose: root.dispose});
  parent.append(wall);
  paint();
  for (const entry of entries) entry.initPreview();
  initializing = false;
  paint();
}
function sourceFolder(path){return path.split(/[\\/]/).filter(Boolean).pop()||path;}
function collectionTile(name, ids, select, path='', missing=0, directory=false) {
  return {id:path ? 'folder:' + path : 'collection:' + name, name, ids, select, path, directory,
    count:ids.length + ' 项媒体' + (missing ? ' · 另有 ' + missing + ' 项不在本次扫描结果或已隐藏' : '')};
}
function collectionArtwork(ids, invalidate) {
  const items = ids.map(id => byId.get(id)).filter(Boolean);
  // Limit retries to distinct files and prefer existing art.
  const rank = item => centerArt(item.preview) ? 2 : previewAllowed(item) ? 1 : 0;
  const candidates = [...new Map(items.sort((a,b) => rank(b)-rank(a)).map(item => [previewFile(item)?.id,item])).values()].slice(0,3);
  if (!candidates.length) return null;

  let index = 0;
  const preview = previewEntry(candidates[0], invalidate);
  const attach = preview.attachCover;
  const useCandidate = () => {
    const item = candidates[index];
    preview.title = item.title;
    preview.photo = item.kind === 'photo';
    setPreviewArt(item, preview.cover);
  };
  preview.attachCover = element => {
    attach(element);
    if (!element) return;
    element.previewFallback = () => {
      if (index + 1 >= candidates.length) return false;
      index++;
      useCandidate();
      return true;
    };
  };
  preview.start = useCandidate;
  return preview;
}
function showNavigationCards(cards, className, type) {
  const host = make('div', className);
  const view = mountCenterNavigation(host);
  let initializing = true;
  const render = () => view.render({cards, type});
  if (type === 'collection') {
    for (const card of cards) card.preview = collectionArtwork(card.ids, () => { if (!initializing) render(); });
  }
  reactMediaViews.push({dispose:view.dispose});
  $('center-content').append(host);
  render();
  for (const card of cards) card.preview?.start();
  initializing = false;
  if (type === 'collection') render();
}

const availabilityControls=new Map();
let collectionOptionsSignature='';
function trackAvailability(control,allowed){availabilityControls.set(control,allowed);control.disabled=!allowed();}
function syncAvailability(){for(const [control,allowed]of availabilityControls){if(control.isConnected===false)availabilityControls.delete(control);else control.disabled=!allowed();}for(const view of reactMediaViews)view.paint?.();detailBindings?.paint();}
function syncSelection(){if(!catalog)return;if(selected.size<200&&['已达到200项选择上限，请分批处理。','一次最多选择200项，请分批处理。'].includes($('center-error').textContent))message();syncAvailability();$('select-page').disabled=$('invert-page').disabled=busy||!pageItems.length;$('collection-submit').disabled=busy;$('collection-submit').textContent=busy?'正在保存…':'保存';const reviewing=view==='review'&&!globalSearch();$('manage-bar').hidden=!manage||reviewing;$('manage-toggle').hidden=reviewing;$('selected-count').textContent=`已选 ${selected.size} 项`;$('manage-toggle').textContent=manage?'完成整理':'整理模式';$('manage-toggle').setAttribute('aria-pressed',String(manage));
  for(const id of ['add-collection','create-selection-collection','delete-selected','remove-collection','clear-selection'])$(id).disabled=busy||!selected.size;
  const chosen=[...selected].map(id=>byId.get(id)).filter(Boolean),chosenFiles=centerMediaIds(chosen);if(selected.size)$('selected-count').textContent+=` · ${chosenFiles.length} 个文件 · ${size(chosenFiles.reduce((total,id)=>total+(byFile.get(id)?.bytes||0),0))}`+(chosenFiles.length>200?' · 每次最多清理 200 个文件，请减少选择':'');$('compare-selected').disabled=busy||chosen.length!==2||chosen.some(item=>item.kind!=='photo'||item.files.length!==1);$('delete-selected').disabled=!canTrash(centerMediaIds(chosen));$('add-collection').disabled=busy||!selected.size||!Object.keys(catalog.state.collections).length;$('remove-collection').hidden=!collection||globalSearch();
  $('target-collection').disabled=busy;
  const collections=Object.entries(catalog.state.collections),signature=JSON.stringify(collections.map(([id,item])=>[id,item.name]));$('target-collection').hidden=$('add-collection').hidden=!collections.length;if(signature!==collectionOptionsSignature){collectionOptionsSignature=signature;const prior=$('target-collection').value;$('target-collection').replaceChildren();for(const [id,item]of collections){const option=make('option','',item.name);option.value=id;$('target-collection').append(option);}if(catalog.state.collections[prior])$('target-collection').value=prior;}
}
function retainSelection(selection,ids){const allowed=new Set(ids);for(const id of selection)if(!allowed.has(id))selection.delete(id);}
function resetLocation(){reviewSelected.clear();reviewInitialized=false;reviewFeedback='';page=folderPage=0;album=collection=tag=directory='';selected.clear();}
function fillFilters(){
  for(const [id,values,label]of [['filter-year',[...new Set(catalog.items.map(centerYear).filter(Boolean))].sort().reverse(),'全部年份'],['filter-genre',[...new Set(catalog.items.flatMap(item=>item.metadata.genres||[]))].sort(),'全部类型标签']]){
    const prior=$(id).value;$(id).replaceChildren();for(const value of ['',...values]){const option=make('option','',value||label);option.value=value;$(id).append(option);}$(id).value=values.includes(prior)?prior:'';
  }
}
const browsePositions=new Map();
function positionKey(){return JSON.stringify([view,directory,album,collection,tag,submittedQuery,...['search-scope','media-kind','media-order','filter-year','filter-genre','filter-duration','filter-resolution','photo-layout'].map(id=>$(id).value),$('include-subfolders').checked]);}
function scrollBrowse(position){if(typeof window.scrollTo==='function')window.scrollTo(position?.x||0,position?.y||0);}
function browseTo(next={}){
  const key=positionKey();browsePositions.delete(key);browsePositions.set(key,{page,folderPage,x:window.scrollX||0,y:window.scrollY||0});if(browsePositions.size>100)browsePositions.delete(browsePositions.keys().next().value);
  view=next.view||view;directory=next.directory||'';album=next.album||'';collection=next.collection||'';tag=next.tag||'';selected.clear();reviewSelected.clear();
  const prior=browsePositions.get(positionKey());page=prior?.page||0;folderPage=prior?.folderPage||0;render();scrollBrowse(prior);
}
function turnPage(offset,folders=false){if(folders)folderPage+=offset;else page+=offset;render();scrollBrowse();}
function enterDirectory(path){browseTo({directory:path});}

function renderDirectories(paths){
  const nodes=catalog.directories||{},kind=$('media-kind').value,year=$('filter-year').value,genre=$('filter-genre').value,duration=$('filter-duration').value,resolution=$('filter-resolution').value;
  const filtering=!!(kind||year||genre||duration||resolution);
  const folderItems=path=>centerFilter([...centerFolderIds(nodes,path,true)].map(id=>byId.get(id)).filter(Boolean),{kind,year,genre,duration,resolution});
  const matching=filtering?new Set(centerFilter(catalog.items,{kind,year,genre,duration,resolution}).map(item=>item.id)):null;
  const rows=paths.filter(path=>!filtering||matching.size>0&&centerFolderHasMatch(nodes,path,matching)).map(path=>({path}));
  rows.sort((a,b)=>centerNameCompare(a.path,b.path));const pages=Math.max(1,Math.ceil(rows.length/galleryPageSize));folderPage=Math.max(0,Math.min(folderPage,pages-1));
  const cards = rows.slice(folderPage * galleryPageSize, (folderPage + 1) * galleryPageSize).map(({path}) =>
    collectionTile(nodes[path].name, folderItems(path).map(item => item.id), () => enterDirectory(path), path, 0, true));
  showNavigationCards(cards, 'wall video-wall', 'collection');
  if(rows.length>galleryPageSize){const pager=make('div','pager'),previous=button('上一页文件夹',()=>turnPage(-1,true)),next=button('下一页文件夹',()=>turnPage(1,true));previous.disabled=folderPage===0;next.disabled=folderPage>=pages-1;pager.append(previous,make('span','muted',`文件夹第 ${folderPage+1}/${pages} 页 · 共 ${rows.length} 个`),next);$('center-content').append(pager);}
  if(!rows.length&&!directory)$('center-content').append(make('p','empty','没有匹配的媒体目录。试试清除筛选，或从“媒体库”添加目录并扫描。'));return rows.length;
}
function renderDirectoryBreadcrumb(){
  const nodes=catalog.directories||{},chain=[],visited=new Set();let path=directory;
  while(nodes[path]&&!visited.has(path)){visited.add(path);chain.unshift(path);path=nodes[path].parent;}
  $('center-breadcrumb').append(button('↑ 上一级',()=>enterDirectory(nodes[directory]?.parent||'')),button('全部目录',()=>enterDirectory('')));for(const key of chain)$('center-breadcrumb').append(button(nodes[key].name,()=>enterDirectory(key)));
  $('center-breadcrumb').append(make('div','muted album-path',directory));
  const folderLabel=nodes[directory]?.folder_label??catalog.state.folder_labels?.[directory],label=sourceFolder(directory);
  $('center-breadcrumb').append(button(folderLabel?'查看标签：'+folderLabel:'以“'+label+'”作为目录标签',async()=>{if(folderLabel){browseTo({view:'tags',tag:folderLabel});}else if(await update({action:'folder_label',path:directory,label}))message('已绑定目录标签。该目录及子目录的照片、视频会集中在此标签；以后新增文件重扫后自动加入。','success');}));
  if(folderLabel)$('center-breadcrumb').append(button('取消目录标签',()=>update({action:'folder_label',path:directory,label:''})));
  const folder=directory,classification=make('select');classification.setAttribute('aria-label','本目录的视频分类');
  for(const [value,text]of [['auto','继承上级 / 自动识别'],['movie','电影目录'],['video','普通视频目录']]){const option=make('option','',text);option.value=value;classification.append(option);}
  classification.value=nodes[folder]?.folder_kind??(catalog.state.folder_kinds?.[folder]||'auto');trackAvailability(classification,()=>!busy);
  classification.onchange=async()=>{
    const kind=classification.value,previous=nodes[folder]?.folder_kind??(catalog.state.folder_kinds?.[folder]||'auto');let saved=false;
    if(await update({action:'folder_kind',path:folder,kind},()=>{saved=true;}))message('目录分类已保存，当前及子目录的视频已更新；照片不受影响。单项手动分类优先，新文件扫描后沿用。','success');
    else if(!saved)classification.value=previous;
  };
  const setting=make('label','actions muted');setting.append(make('span','','视频分类（含子目录）'),classification);$('center-breadcrumb').append(setting);


}

function reviewSelectable(groups) {
  return groups.length > 0 && !busy && !centerStale && mediaAccess.available && !catalog.restored
    && !catalog.operation_state?.running && !catalog.operation_state?.warnings?.length;
}
function reviewSelectCopies(groups) {
  const next = new Set();
  let limited = false;
  groupsLoop: for (const group of groups) {
    if (group.files.length < 2 || !group.files.every(file => canTrash([file.id]))) continue;
    const favorites = group.files.filter(file => byId.get(file.owner)?.favorite);
    const kept = new Set((favorites.length ? favorites : group.files.slice(-1)).map(file => file.id));
    for (const file of group.files) {
      if (kept.has(file.id)) continue;
      if (next.size < 200) next.add(file.id);
      else { limited = true; break groupsLoop; }
    }
  }
  reviewSelected = next;
  reviewFeedback = limited ? '已选前 200 个文件，请分批处理；自动勾选保留已收藏项。'
    : '已保留所有已收藏项；没有收藏的组保留最后一份。';
}
function reviewVisibleIds(groups, limit=Infinity) {
  const ids = new Set();
  for (const group of groups) for (const file of group.files) {
    if (ids.has(file.id) || !canTrash([file.id])) continue;
    ids.add(file.id);
    if (ids.size >= limit) return ids;
  }
  return ids;
}
function reviewChoose(groups) {
  if (!reviewSelectable(groups)) return;
  if (reviewMode === 'exact') reviewSelectCopies(groups);
  else {
    const ids = reviewVisibleIds(groups, 201);
    reviewSelected = new Set([...ids].slice(0, 200));
    reviewFeedback = ids.size > 200 ? '已选前 200 个文件，请分批处理其余文件。'
      : '已选择当前结果中的文件；相似照片可能不同，请逐一核对。';
  }
  syncAvailability();
}
function reviewInvert(groups) {
  if (!reviewSelectable(groups)) return;
  const next = new Set([...reviewVisibleIds(groups)].filter(id => !reviewSelected.has(id)));
  if (reviewMode === 'exact') for (const group of groups) {
    if (group.files.every(file => next.has(file.id))) next.delete(group.files[group.files.length - 1].id);
  }
  reviewSelected = new Set([...next].slice(0, 200));
  reviewFeedback = next.size > 200 ? '反选结果超过 200 个，已选前 200 个，请分批处理。'
    : reviewMode === 'exact' ? '已反选，并为每组保留至少一份。' : '已反选；相似照片可能不同，请逐一核对。';
  syncAvailability();
}
function reviewPick(id, checked) {
  if (!canTrash([id])) return;
  if (checked && reviewSelected.size >= 200 && !reviewSelected.has(id)) {
    reviewFeedback = '每批最多 200 个文件，请分批处理。';
  } else {
    if (checked) reviewSelected.add(id);
    else reviewSelected.delete(id);
    reviewFeedback = '';
  }
  syncAvailability();
}
function reviewCanKeep(group) {
  return group.files.length > 1 && group.files.length <= 201 && group.files.every(entry => canTrash([entry.file.id]));
}
function reviewKeep(group, id) {
  if (!reviewCanKeep(group)) return;
  const next = new Set(reviewSelected);
  for (const {file} of group.files) next.delete(file.id);
  for (const {file} of group.files) if (file.id !== id) next.add(file.id);
  if (next.size > 200) {
    reviewFeedback = `合计将超过 200 个文件（${next.size} 项），已保留原选择。请先处理或减少已选文件，再选择本组。`;
    message(reviewFeedback);
    syncAvailability();
    return;
  }
  reviewSelected = next;
  reviewFeedback = `本组已勾选 ${group.files.length-1} 个副本，合计 ${next.size} 个文件；其他组选择已保留。请预览并确认后再清理。`;
  syncAvailability();
}
function reviewTrashSelected() {
  const exact = catalog.review?.exact || [];
  if (exact.some(group => group.files.every(file => reviewSelected.has(file.id)))) {
    reviewFeedback = '精确重复组至少保留一份，请取消勾选要保留的文件。';
    message(reviewFeedback);
    syncAvailability();
    return;
  }
  const selection = [...reviewSelected];
  if (!canTrash(selection)) {
    reviewFeedback = '所选文件暂时无法处理，请检查磁盘连接或刷新后重试；选择会保留。';
    syncAvailability();
    return;
  }
  const kept = exact.filter(group => group.files.some(file => reviewSelected.has(file.id)))
    .flatMap(group => group.files.filter(file => !reviewSelected.has(file.id)).map(file => file.path));
  openFileReview('delete', selection, kept.length ? '将保留：' + kept.join('、') + '；清理所选 ' + selection.length + ' 份。' : '');
}
function reviewEntry(group, index, invalidate) {
  const payload = {action: 'review_similarity', id: group.id, dismissed: !showDismissedSimilar};
  const first = group.files[0];
  return {
    key: group.id || group.sha256 || index,
    number: page * 10 + index + 1,
    decision: group.decision,
    sizeSummary: group.files.length + ' 个文件 · 每个 ' + size(first.bytes) + ' · 保留一份最多可清理 '
      + size(first.bytes * Math.max(0, group.files.length - 1)),
    restore: () => update(payload),
    decide: reviewMode === 'similar' && !showDismissedSimilar ? (decision, onSaved) => update({...payload, decision}, () => {
      if (decision === 'keep_both') {
        for (const file of group.files) reviewSelected.delete(file.id);
        reviewFeedback = '';
      }
      onSaved?.();
    }) : undefined,
    files: group.files.map(file => {
      const owner = byId.get(file.owner);
      const dimensions = file.kind === 'photo' ? file.metadata : file.video;
      const facts = [owner?.favorite ? '★ 已收藏' : '', size(file.bytes || 0), file.kind === 'video' ? centerDuration(file.video?.duration_seconds) : '',
        dimensions?.width && dimensions?.height ? dimensions.width + ' × ' + dimensions.height : ''].filter(Boolean).join(' · ');
      return Object.assign(previewEntry({title: file.name, preview: file.preview, kind: file.kind, files: [file]}, invalidate), {file, owner, facts});
    }),
  };
}
function renderReview() {
  const exact = reviewMode === 'exact';
  const review = catalog.review || {};
  const reviewData = showDismissedSimilar && !exact ? {...review, similar: review.dismissed_similar || []} : review;
  const query = submittedQuery, kind = $('media-kind').value, year = $('filter-year').value, genre = $('filter-genre').value;
  const duration = $('filter-duration').value, resolution = $('filter-resolution').value;
  const groups = centerReviewGroups(reviewData, {mode: reviewMode, query, kind, year, genre, duration, resolution, owners: byId,
    order: exact && reviewSpaceSort ? 'reclaim' : $('media-order').value});
  const pages = Math.max(1, Math.ceil(groups.length / 10));
  page = Math.max(0, Math.min(page, pages - 1));
  $('center-subtitle').textContent = (query ? '在当前分组中搜索 · ' : '') + groups.length + ' 组 · 显示整组供核对';
  const priorSize = reviewSelected.size;
  retainSelection(reviewSelected, groups.flatMap(group => group.files.map(file => file.id)));
  if (reviewSelected.size !== priorSize) reviewFeedback = '';
  if (exact && !reviewInitialized && groups.some(group => group.files.length > 1 && group.files.every(file => canTrash([file.id])))) {
    reviewInitialized = true;
    reviewSelectCopies(groups);
  }

  let empty = '';
  if (!groups.length) {
    empty = '没有匹配的' + (exact ? '精确重复' : '相似照片') + '分组。可清除筛选，或重新扫描更新结果。';
    if (!exact && !query && !kind && !year && !genre && !duration && !resolution) {
      empty = showDismissedSimilar ? '还没有已核对的相似照片。' : '当前没有待核对的相似照片。';
      if (!showDismissedSimilar && review.dismissed_similar?.length) empty += '可从“已核对”恢复。';
    }
  }
  const actions = {
    canTrash: id => canTrash([id]), canOpenFile, openDetail, play: openOriginal, select: reviewPick, keep: reviewKeep,
    setMode(mode) { reviewMode = mode; applyBrowseFilters(); },
    toggleDismissed() { showDismissedSimilar = !showDismissedSimilar; applyBrowseFilters(); },
    sortSpace() { reviewSpaceSort = !reviewSpaceSort; page = 0; render(); scrollBrowse(); },
    selectAll: () => reviewChoose(groups),
    invert: () => reviewInvert(groups),
    clear() { reviewSelected.clear(); reviewFeedback = ''; syncAvailability(); },
    compare: (ids, decide) => openFileReview('compare', ids, '', decide),
    trash: ids => openFileReview('delete', ids),
    trashSelected: reviewTrashSelected,
  };
  const root = mountCenterReview($('center-content'));
  let initializing = true;
  const entries = groups.slice(page * 10, page * 10 + 10).map((group, index) => reviewEntry(group, index, () => {
    if (!initializing) paint();
  }));
  function paint() {
    for (const group of entries) group.allowKeep = exact && reviewCanKeep(group);
    const chosen = [...reviewSelected];
    root.render({groups: entries, actions, state: {
      mode: reviewMode, exact, dismissed: showDismissedSimilar, busy, spaceSort: reviewSpaceSort, empty,
      counts: {exact: review.exact?.length || 0, similar: review.similar?.length || 0},
      dismissedCount: review.dismissed_similar?.length || 0,
      notes: [!exact && review.similar_note, ...(review.warnings || [])].filter(Boolean),
      selected: reviewSelected, feedback: reviewFeedback, available: reviewSelectable(groups), allowBatch: canTrash(chosen),
      chosenSize: size(chosen.reduce((total, id) => total + (byFile.get(id)?.bytes || 0), 0)),
    }});
  }
  reactMediaViews.push({paint, dispose: root.dispose});
  paint();
  for (const group of entries) for (const entry of group.files) entry.initPreview();
  initializing = false;
  $('center-pager').hidden = !groups.length;
  $('center-page').textContent = `第 ${page + 1}/${pages} 页 · 共 ${groups.length} 组`;
  $('center-prev').disabled = page === 0;
  $('center-next').disabled = page >= pages - 1;
  syncSelection();
}
function syncMediaFilters(){
  const fixedKind=!globalSearch()&&({movies:'movie',videos:'video',photos:'photo'}[view]||(view==='review'&&reviewMode==='similar'?'photo':''));
  // The page already defines its type. Hidden filters must not exclude its media.
  $('media-kind').hidden=!!fixedKind;if(fixedKind)$('media-kind').value='';
  const photosOnly=fixedKind==='photo'||$('media-kind').value==='photo';
  for(const id of ['filter-duration','filter-resolution','filter-genre']){$(id).hidden=photosOnly;if(photosOnly)$(id).value='';}
}
function render(){if(!catalog)return;announceCenterView();syncMediaFilters();previewObserver?.disconnect();if($('media-detail').open&&detailBindings?.art?.previewObserved&&detailBindings.art.isConnected!==false)previewObserver?.observe(detailBindings.art);$('photo-layout').hidden=view!=='photos'||globalSearch();const query=submittedQuery,kind=$('media-kind').value,all=globalSearch();const ids=all?null:directory?centerFolderIds(catalog.directories||{},directory,$('include-subfolders').checked):album?new Set(catalog.folders[album]||[]):collection?new Set(catalog.state.collections[collection]?.ids||[]):null;
  const context=collection?catalog.state.collections[collection]?.name||'合集':album?sourceFolder(album):directory?sourceFolder(directory):titles[view]||titles.home;
  const foldersOnly=view==='resources'&&!directory&&!query;
  const candidates=ids?[...ids].map(id=>byId.get(id)).filter(Boolean):catalog.items;
  clearReactMediaViews();pageItems=[];
  visible=foldersOnly?[]:centerFilter(candidates,{view,query,global:all,kind,tag:all?'':tag,order:$('media-order').value||'recent',year:$('filter-year').value,genre:$('filter-genre').value,duration:$('filter-duration').value,resolution:$('filter-resolution').value,searchCache});
  $('center-title').textContent=query?(all?'全部媒体 · 搜索结果':view==='review'?titles.review:context+' · 搜索结果'):context;
  if(selected.size)retainSelection(selected,visible.map(item=>item.id));
  $('center-subtitle').textContent=(catalog.restored?'备份快照 · ':'')+(query?(all?'在本次媒体库中全局搜索 · ':'在当前页面中搜索 · '):'')+`${visible.length} 项媒体`+(!all&&tag?' · 标签：'+tag:'');if(!query&&!all&&view==='movies')$('center-subtitle').textContent+=' · 按作品计数，版本和分段在详情中选择';if(!query&&!all&&view==='videos')$('center-subtitle').textContent+=' · 含尚未归类为电影的文件，可按时长筛选';$('clear-search').hidden=!query;$('create-collection').hidden=view!=='collections'||!!collection||!!album||!!query;
  $('recursive-label').hidden=view!=='resources'||!directory||all;const filters=[kind,$('filter-duration').value,$('filter-resolution').value,$('filter-year').value,$('filter-genre').value,$('media-order').value&&$('media-order').value!=='recent'].filter(Boolean).length;$('center-options-summary').textContent=filters?`筛选与排序 · ${filters} 项`:'筛选与排序';$('reset-filters').hidden=!filters;
  $('center-content').replaceChildren();$('center-breadcrumb').replaceChildren();$('center-pager').hidden=true;
  const status=[];if(catalog.hidden_files)status.push(`已按本次扫描的回收站成功记录隐藏 ${catalog.hidden_files} 个文件；如已恢复，请重新扫描。`);if(catalog.missing_files)status.push(`已暂时隐藏 ${catalog.missing_files} 个确认不在原位置的文件；恢复后点“刷新页面”，后台核对完成后会重新显示。`);if(collection&&!all){const missing=(catalog.state.collections[collection]?.ids||[]).filter(id=>!byId.has(id)).length;if(missing)status.push(`此合集另有 ${missing} 项不在本次扫描结果或已隐藏；合集记录仍保留，可切换扫描结果或重新扫描对应目录。`);}if(catalog.unavailable_files)status.push(`${catalog.unavailable_files} 个文件暂时无法访问，记录已保留；请检查磁盘连接或权限。`);if(catalog.operation_state?.running)status.push('文件操作正在进行，状态将自动更新。');if(catalog.operation_state?.warnings?.length)status.push('操作记录待核对，已暂停清理。请从整理工具查看操作记录。');centerStatusBase=status.join(' ');availabilityNotice();
  if(catalog.pending_scan){const hint=make('p','muted','扫描仍在后台继续，清单、时长和已生成的小图会分批更新。新发现或变化的媒体暂只供浏览；其他已扫描目录保持可用。');$('center-content').append(hint);}
  if(catalog.scan_complete){$('center-content').append(make('p','muted','扫描已完成。当前浏览与选择已保留；返回主界面点击“查看新结果”后可操作本轮新增或变化的文件。'));}
  if(catalog.unified_library&&view==='review')$('center-content').append(make('p','muted','这里汇总已有完整校验和相似候选；要完整检查不同扫描目录之间的重复，请勾选这些目录一起扫描。'));
  for(const job of catalog.operation_state?.unfinished||catalog.operation_state?.resumable?.map(job=>({...job,can_resume:true}))||[]){
    const row=make('div','actions batch-recovery'),labels={running:'处理中',external_running:'处理中',interrupted:'异常中断，需核对',stopped:'已停止',cancelled:'已取消'};
    row.append(make('span','muted','回收站批次 · '+(labels[job.status]||'未完成')+' · 已完成 '+(job.completed||0)+'/'+job.total+' · '+job.created_at),button('查看进度与明细',()=>reportTrashProgress(job.id,load)));
    if(job.can_resume)row.append(button('继续核对未处理项',async event=>{const control=event.currentTarget;if(control.disabled)return;control.disabled=true;try{await reportResumeTrash(job.id,load,text=>message(text),()=>{},()=>control.isConnected!==false);}finally{control.disabled=false;}}));
    $('center-content').append(row);
  }
  if(view==='review'&&!all){$('recursive-label').hidden=true;renderReview();return;}
  if(all)$('center-breadcrumb').append(button('← 返回'+context,clearSearch));
  if(directory&&!all)renderDirectoryBreadcrumb();
  if(!all&&(album||collection||tag)){$('center-breadcrumb').append(button('← 返回'+(tag?'标签':'相册与合集'),()=>{resetSearch();browseTo();}));if(collection){$('center-breadcrumb').append(button('重命名合集',()=>editCollection(collection)),button('删除合集记录',async()=>{const id=collection;if(await update({action:'delete_collection',id})&&view==='collections'&&collection===id){resetLocation();render();}}));$('center-breadcrumb').append(make('span','muted','只修改合集记录，原文件保留。'));}}
  if(view==='home'&&!query&&!kind&&!tag&&!$('filter-year').value&&!$('filter-genre').value&&!$('filter-duration').value&&!$('filter-resolution').value&&$('media-order').value==='recent'){
    const counts = {movie:0, video:0, photo:0, favorite:0};
    let movieFiles = 0;
    for (const item of catalog.items) {
      counts[item.kind]++;
      if (item.favorite) counts.favorite++;
      if (item.kind === 'movie') movieFiles += item.files.length;
    }
    showNavigationCards([['movie','电影','movies'],['video','视频','videos'],['photo','照片','photos'],['favorite','收藏','favorites']].map(([id,label,target]) => ({
      id, label, count:counts[id], description:id === 'movie' ? '部作品 · ' + movieFiles + ' 个视频文件' : id === 'video' ? '个普通视频文件' : '',
      select:() => switchCenterView(target),
    })), 'counts', 'count');
    const recentItems=catalog.recent.map(id=>byId.get(id)).filter(Boolean).slice(0,8),latestItems=visible.slice(0,12);if(recentItems.length){$('center-content').append(make('h2','','最近打开'));showRows(recentItems,$('center-content'));}
    $('center-content').append(make('h2','','最近更新'),make('p','muted','按文件修改时间展示；系统播放器不回传播放进度。'));pageItems=[...new Map([...recentItems,...latestItems].map(item=>[item.id,item])).values()];showRows(latestItems,$('center-content'));
    const albums = Object.entries(catalog.folders)
      .map(([path,ids]) => ({path,ids,mtime:ids.reduce((value,id) => Math.max(value,byId.get(id)?.mtime || 0),0)}))
      .sort((a,b) => b.mtime-a.mtime).slice(0,4);
    if (albums.length) {
      $('center-content').append(make('h2','','目录相册'));
      showNavigationCards(albums.map(({path,ids}) => collectionTile(sourceFolder(path), ids,
        () => browseTo({view:'collections',album:path}), path)), 'wall', 'collection');
    }
    syncSelection();return;
  }
  if(view==='resources'&&!query){const nodes=catalog.directories||{};const folderCount=renderDirectories(directory?nodes[directory]?.children||[]:Object.keys(nodes).filter(path=>!nodes[path].parent));if(directory)$('center-subtitle').textContent=(catalog.restored?'备份快照 · ':'')+folderCount+' 个子文件夹 · '+($('include-subfolders').checked?'含子目录 ':'本层 ')+visible.length+' 项媒体';if(!directory){$('center-subtitle').textContent='选择目录逐层浏览 · '+catalog.items.length+' 项媒体';syncSelection();return;}if(visible.length)$('center-content').append(make('h2','', $('include-subfolders').checked?'本目录及子目录的媒体':'本层媒体'));}
  if(view==='collections'&&!query&&!collection&&!album){
    const tiles=[],matched=new Set(visible.map(item=>item.id)),filtered=kind||$('filter-year').value||$('filter-genre').value||$('filter-duration').value||$('filter-resolution').value;
    function tile(id,name,ids,handler,path=''){
      const shown=ids.filter(id=>matched.has(id));if(filtered&&!shown.length)return;
      const items=shown.map(id=>byId.get(id)),missing=ids.filter(id=>!byId.has(id)).length;tiles.push({name,mtime:items.reduce((value,item)=>Math.max(value,item.mtime),0),oldest:items.length?items.reduce((value,item)=>Math.min(value,item.mtime),Infinity):0,bytes:items.reduce((value,item)=>value+item.bytes,0),card:{...collectionTile(name,shown,handler,path,missing),id}});
    }
    for(const [id,item]of Object.entries(catalog.state.collections))tile('collection:'+id,item.name,item.ids,()=>browseTo({collection:id}));
    for(const [path,ids]of Object.entries(catalog.folders))tile('album:'+path,sourceFolder(path),ids,()=>browseTo({album:path}),path);
    const order=$('media-order').value,name=(a,b)=>centerNameCompare(a.name,b.name);tiles.sort((a,b)=>order==='name'?name(a,b):order==='size'?b.bytes-a.bytes||name(a,b):order==='oldest'?a.oldest-b.oldest||name(a,b):b.mtime-a.mtime||name(a,b));
    const tilePages=Math.max(1,Math.ceil(tiles.length/galleryPageSize));page=Math.max(0,Math.min(page,tilePages-1));showNavigationCards(tiles.slice(page*galleryPageSize,page*galleryPageSize+galleryPageSize).map(tile=>tile.card),'wall video-wall','collection');$('center-pager').hidden=!tiles.length;$('center-page').textContent=`第 ${page+1}/${tilePages} 页 · ${tiles.length} 个相册与合集`;$('center-prev').disabled=page===0;$('center-next').disabled=page>=tilePages-1;
    if(!tiles.length)$('center-content').append(make('p','empty','没有匹配的相册与合集。试试清除筛选，或添加媒体目录。'));syncSelection();return;
  }
  if(view === 'tags' && !query && !tag) {
    const counts = new Map();
    for (const item of visible) for (const label of item.tags) counts.set(label, (counts.get(label) || 0) + 1);
    showNavigationCards([...counts].sort((a,b) => b[1]-a[1]).map(([label,count]) => ({
      id:label, label:label + ' · ' + count, select:() => browseTo({tag:label}),
    })), 'chips', 'tag');
    $('center-subtitle').textContent = counts.size + ' 个标签 · ' + visible.length + ' 项媒体';
    if (!counts.size) {
      $('center-content').append(make('p','empty',catalog.items.some(item => item.tags.length)
        ? '当前筛选下没有标签，可清除筛选查看已有标签。' : '还没有标签，不需要重新扫描。可在媒体详情添加标签，或直接用下方的文件夹名创建标签。'));
      showNavigationCards(Object.keys(catalog.folders).slice(0,20).map(path => {
        const label = sourceFolder(path);
        return {id:path,path,label:'以“' + label + '”建标签',select:() => update({action:'folder_label',path,label})};
      }), 'actions', 'folderLabel');
    }
    syncSelection();return;
  }
  if(view==='photos'&&!all&&$('photo-layout').value==='timeline'){const order=$('media-order').value||'recent';visible=centerTimelineOrder(visible,order);$('center-subtitle').textContent+=' · '+(order==='oldest'?'月份从旧到新':'月份从新到旧')+' · 月内'+({recent:'最近更新',oldest:'最早更新',name:'按名称',size:'按大小'}[order]||'最近更新');}
  const pages=Math.max(1,Math.ceil(visible.length/galleryPageSize));page=Math.max(0,Math.min(page,pages-1));pageItems=visible.slice(page*galleryPageSize,page*galleryPageSize+galleryPageSize);if(view==='photos'&&!all&&$('photo-layout').value==='timeline'){const months=new Map();for(const item of pageItems){const month=item.metadata.timeline_month||'';if(!months.has(month))months.set(month,[]);months.get(month).push(item);}for(const [month,items]of months){$('center-content').append(make('h2','',month||'日期未知'),make('p','muted',items.some(item=>item.metadata.timeline_source!=='EXIF 拍摄日期')?'含文件名或文件时间推测日期，详情可查看来源。':'按拍摄日期归组'));showRows(items,$('center-content'),'photo');}}else showRows(pageItems,$('center-content'),kind||(!query&&(view==='photos'?'photo':view==='videos'?'video':''))||(visible.length&&visible.every(item=>item.kind===visible[0].kind)?visible[0].kind:''));
  const unclassifiedMovies=view==='movies'&&!query&&!filters&&!catalog.items.some(item=>item.kind==='movie')&&catalog.items.some(item=>item.kind==='video');if(!visible.length&&unclassifiedMovies){$('center-content').append(make('p','empty','目前没有归类为电影的项目。普通视频仍在“视频”中；没有本地影片资料或明确电影目录时不会自动猜测，不必为分类重新扫描。'),button('查看视频并标为电影',()=>switchCenterView('videos'),'primary'));}
  if(!visible.length&&!unclassifiedMovies)$('center-content').append(make('p','empty',view==='resources'&&directory&&!$('include-subfolders').checked&&catalog.directories[directory]?.children.length?'本层没有匹配的媒体。可进入子文件夹，或勾选“包含子文件夹”。':collection&&!query&&!filters?(catalog.state.collections[collection]?.ids.length?'此合集的媒体不在当前扫描结果中。可切换到包含这些文件的扫描结果，或重新扫描对应目录；合集记录仍然保留。':'这个合集还没有媒体。在照片、视频或电影页进入整理模式，勾选后选择此合集，再点击“加入合集”；原文件位置不变。'):view==='favorites'?'没有匹配的收藏。可在媒体详情收藏，或清除当前筛选。':'没有匹配的媒体。试试清除筛选或添加媒体目录。'));
  $('center-pager').hidden=!visible.length;$('center-page').textContent=`第 ${page+1}/${pages} 页 · 共 ${visible.length} 项`;$('center-prev').disabled=page===0;$('center-next').disabled=page>=pages-1;syncSelection();
}
function centerOverlay(open){if(typeof reportOverlay==='function')reportOverlay(open);}
function openDetail(item,sequence=visible){detailOriginKey=positionKey();detailEpoch++;detailSequence=sequence.filter(media=>media.kind===item.kind);if(!detailSequence.some(media=>media.id===item.id))detailSequence=[item];detailIndex=detailSequence.findIndex(media=>media.id===item.id);renderDetail();if(!$('media-detail').open)$('media-detail').showModal();centerOverlay(true);}
function detailKey(item){return JSON.stringify([item.id,item.kind,item.title,item.tag_key,item.manual_kind,item.folder_kind,item.metadata,item.files,mediaAccess.available,catalog.restored]);}
function detailFacts(item) {
  const metadata = item.metadata || {};
  return [['类型', labels[item.kind]], ['年份', metadata.year], ['类型标签', (metadata.genres || []).join('、')],
    ['演员', (metadata.actors || []).join('、')], ['导演', (metadata.directors || []).join('、')],
    ['尺寸', metadata.width && metadata.height ? metadata.width + ' × ' + metadata.height : ''],
    [metadata.date_source === 'tiff_datetime' ? '照片记录时间' : '拍摄时间', metadata.date_original || metadata.date || metadata.date_taken],
    ['日期依据', metadata.timeline_source], ['相机', metadata.camera || metadata.model], ['文件大小', size(item.bytes)]]
    .filter(([, value]) => value);
}

function moveDetail(offset) {
  const next = detailIndex + offset;
  if (next < 0 || next >= detailSequence.length) return;
  detailIndex = next;
  detailEpoch++;
  renderDetail();
}
function releaseDetailPlayer(player) {
  player.pause();
  player.removeAttribute('src');
  player.load();
}
function disposeDetail() {
  if (!detailBindings) return;
  const binding = detailBindings;
  detailBindings = null;
  if (binding.art?.previewObserved) previewObserver?.unobserve(binding.art);
  for (const player of binding.players.values()) releaseDetailPlayer(player);
  binding.root.dispose();
}

function detailFileEntry(file, binding, context) {
  return {
    file,
    videoText: centerVideoText(file),
    attachVideo(player) {
      if (player) binding.players.set(file.id, player);
      else binding.players.delete(file.id);
    },
    toggleVideo() {
      if (!currentDetail(context)) return;
      const player = binding.players.get(file.id);
      if (player) {
        binding.players.delete(file.id);
        releaseDetailPlayer(player);
        binding.showingVideos.delete(file.id);
        if ($('detail-status').textContent.startsWith('页内预览无法读取')) $('detail-status').textContent = '';
      } else if (canOpenFile(file, 'preview')) {
        binding.showingVideos.add(file.id);
      }
      binding.paint();
    },
    videoError(event) {
      if (currentDetail(context) && event.currentTarget === binding.players.get(file.id)) {
        $('detail-status').textContent = '页内预览无法读取：可能是浏览器不支持此编码，或文件自扫描后变化。可尝试系统播放；文件变化时需重扫。';
      }
    },
  };
}

function detailActions(item, binding) {
  return {
    move: moveDetail,
    open: (file, action) => performMediaAction(item, file, action),
    browse: directory => navigate('resources', directory),
    trash: id => openFileReview('delete', [id]),
    async saveTags() {
      const context = detailContext(), submitted = binding.tags.value;
      if (!await update({action:'labels', id:item.id, tags:submitted.split(/[,，]/).map(tag => tag.trim()).filter(Boolean)}) || !currentDetail(context)) return;
      const saved = byId.get(item.id)?.local_tags.join(', ');
      if (saved === undefined) return;
      const currentTags = detailBindings.tags;
      if (currentTags.value === submitted) currentTags.value = saved;
      refreshDetail(item.id);
      detailNotice(context, 'detail-feedback', currentTags.value === saved ? '标签已保存。' : '本次标签已保存；新输入的内容尚未保存。');
    },
    async saveNotes() {
      if (busy) return;
      const context = detailContext(), submitted = {rating:Number(binding.rating.value), note:binding.note.value};
      busy = true;
      syncSelection();
      try {
        await request('api/notes', {key:item.tag_key, ...submitted});
        if (await reloadAfterSave(context) && currentDetail(context)) {
          refreshDetail(item.id);
          const matches = Number(detailBindings.rating?.value) === submitted.rating && detailBindings.note?.value === submitted.note;
          detailNotice(context, 'detail-feedback', matches ? '评分与备注已保存。' : '本次评分与备注已保存；新修改的内容尚未保存。');
        }
      } catch (error) {
        detailNotice(context, 'detail-status', error.message);
      } finally {
        busy = false;
        syncSelection();
      }
    },
    async classify() {
      const context = detailContext(), kind = item.kind === 'video' ? 'movie' : 'video';
      if (!await update({action:'media_kind', ids:item.files.map(file => file.id), kind})) return;
      const category = kind === 'movie' ? '电影' : '普通视频';
      message('“' + item.title + '”已改为' + category + '，可在“' + (kind === 'movie' ? '电影' : '视频') + '”中查看。', 'success');
      if (currentDetail(context)) {
        refreshDetail(item.id);
        detailNotice(context, 'detail-feedback', '分类已保存，无需重新扫描。');
      }
    },
    resetKind() {
      return update({action:'media_kind', ids:item.files.map(file => file.id), kind:'auto'});
    },
    async favorite() {
      const context = detailContext(), current = byId.get(item.id);
      if (current && await update({action:'favorite', id:item.id, value:!current.favorite}) && currentDetail(context)) {
        refreshDetail(item.id);
        detailNotice(context, 'detail-feedback', byId.get(item.id).favorite ? '已加入收藏。' : '已取消收藏。');
      }
    },
  };
}

function renderDetail() {
  disposeDetail();
  const item = detailSequence[detailIndex];
  if (!item) return;
  $('detail-title').textContent = item.title;
  $('detail-feedback').textContent = $('detail-status').textContent = '';
  const root = mountCenterDetail($('detail-content'), $('detail-actions'));
  const photo = item.kind === 'photo';
  const tagsSaved = item.local_tags.join(', ');
  const personal = {...item.personal};
  const binding = {root, id:item.id, item, key:detailKey(item), tagKey:item.tag_key,
    tagsSaved, personal, preview:item.preview, players:new Map(), showingVideos:new Set()};
  detailBindings = binding;
  const actions = detailActions(item, binding);
  const refs = Object.fromEntries(['tags','rating','note'].map(field => [field, node => { binding[field] = node; }]));
  const context = detailContext();
  const files = item.files.map(file => detailFileEntry(file, binding, context));
  const facts = detailFacts(item);
  let initializing = true;
  const art = previewEntry(item, () => { if (!initializing) binding.paint(); });
  const attach = art.attachCover;
  art.attachCover = node => { attach(node); binding.art = node; };
  binding.updateArt = updated => setPreviewArt(updated, binding.art);
  binding.paint = () => {
    root.render({actions, refs, state: {
      item:binding.item, photo, busy, manage, facts, preview:art, restored:catalog.restored,
      index:detailIndex, total:detailSequence.length, hasNotes:item.kind === 'movie' && !!item.tag_key,
      initialTags:tagsSaved, initialRating:personal.rating ?? 0, initialNote:personal.note ?? '',
      unknownVideo:!photo && item.files.some(file => !file.video?.duration_seconds || !file.video?.width),
      files:files.map(entry => {
        const {file} = entry;
        return {...entry, showing:binding.showingVideos.has(file.id), inlineAvailable:canOpenFile(file, 'preview'),
          openAvailable:canOpenFile(file), revealAvailable:canOpenFile(file, 'reveal'), trashAvailable:canTrash([file.id]),
          folderAvailable:!!catalog.directories?.[file.folder]};
      }),
    }});
  };
  binding.paint();
  art.initPreview();
  initializing = false;
  binding.paint();
}
function refreshDetail(id){if(!$('media-detail').open||detailSequence[detailIndex]?.id!==id)return;const updated=byId.get(id);if(!updated)return;detailSequence[detailIndex]=updated;
  const binding=detailBindings;if(binding?.id===id&&binding.key===detailKey(updated)){
    // A data refresh keeps the current player, draft and focused input.
    const labels=updated.local_tags.join(', ');if(binding.tags.value===binding.tagsSaved)binding.tags.value=labels;binding.tagsSaved=labels;
    if(binding.rating&&String(binding.rating.value)===String(binding.personal.rating))binding.rating.value=updated.personal.rating;
    if(binding.note&&binding.note.value===binding.personal.note)binding.note.value=updated.personal.note;
    binding.personal={...updated.personal};binding.item=updated;
    if(binding.preview!==updated.preview){binding.preview=updated.preview;binding.updateArt(updated);}
    binding.paint();return;
  }
  // A structural refresh may replace fields; carry only dirty values for this media.
  const drafts={},focused=document.activeElement;let focusField='',selection=null;
  if(binding?.id===id){
    for(const field of ['tags','rating','note']){
      const input=binding[field];if(!input)continue;
      if(field!=='tags'&&binding.tagKey!==updated.tag_key)continue;
      const saved=field==='tags'?binding.tagsSaved:binding.personal[field];
      if(String(input.value)!==String(saved))drafts[field]=input.value;
      if(input===focused){focusField=field;if(typeof input.selectionStart==='number')selection=[input.selectionStart,input.selectionEnd,input.selectionDirection];}
    }
  }
  const position=$('media-detail').scrollTop;renderDetail();
  for(const [field,value]of Object.entries(drafts))if(detailBindings[field])detailBindings[field].value=value;
  const input=detailBindings[focusField];if(input){input.focus({preventScroll:true});if(selection&&typeof input.setSelectionRange==='function')input.setSelectionRange(...selection);}
  $('media-detail').scrollTop=position;
}
let collectionInitialIds=[];
function editCollection(id='',ids=[]){collectionEpoch++;collectionInitialIds=[...ids];editingCollection=id;$('collection-form-title').textContent=id?'重命名合集':'新建合集';$('collection-name').value=id?catalog.state.collections[id].name:'';$('collection-error').textContent='';$('collection-help').textContent=ids.length?'保存后将选中的 '+ids.length+' 项媒体加入新合集；原文件位置不变。':'合集仅保存分类记录，原文件位置不变。';$('collection-form').showModal();centerOverlay(true);$('collection-name').focus();}
$('collection-save').onsubmit=async event=>{
  event.preventDefault();if(busy)return;
  const epoch=collectionEpoch,submitted=$('collection-name').value,initialCount=collectionInitialIds.length;
  const ok=await update({action:editingCollection?'rename':'create',id:editingCollection,name:submitted,...(!editingCollection?{ids:collectionInitialIds}:{})},saved=>{
    // Keep the server-issued identity even if the following refresh fails.
    if(epoch===collectionEpoch&&$('collection-form').open&&saved.created_collection_id){editingCollection=saved.created_collection_id;$('collection-form-title').textContent='重命名合集';}
  });
  if(epoch!==collectionEpoch||!$('collection-form').open)return;
  if(ok&&$('collection-name').value===submitted){$('collection-form').close();if(initialCount){$('target-collection').value=editingCollection;message('合集“'+submitted.trim()+'”已保存，已加入 '+initialCount+' 项媒体；原文件位置不变。','success');}}
  else $('collection-error').textContent=ok?'本次名称已保存；新输入的名称尚未保存。':$('center-error').textContent;
};$('collection-form').addEventListener('close',()=>{collectionEpoch++;centerOverlay(false);});$('collection-cancel').onclick=()=>$('collection-form').close();$('create-collection').onclick=()=>editCollection();$('create-selection-collection').onclick=()=>{if(!busy&&manage&&selected.size)editCollection('',[...selected]);};
function applyBrowseFilters(clearSelection=true){page=folderPage=0;if(clearSelection){selected.clear();reviewSelected.clear();reviewFeedback='';}render();scrollBrowse();}
function resetSearch(){submittedQuery='';$('query').value='';}
function clearSearch(){resetSearch();applyBrowseFilters();}
function submitSearch(){
  submittedQuery=$('query').value.trim();
  applyBrowseFilters();
}
$('query').oninput=event=>{if(!event.isComposing&&!$('query').value&&submittedQuery)clearSearch();};
$('center-search').onsubmit=event=>{event.preventDefault();submitSearch();};
$('clear-search').onclick=clearSearch;
$('search-scope').onchange=submitSearch;
$('media-kind').onchange=()=>applyBrowseFilters();
$('media-order').onchange=()=>{reviewSpaceSort=false;applyBrowseFilters(false);};
$('photo-layout').onchange=()=>applyBrowseFilters(false);
for(const id of ['filter-year','filter-genre','filter-duration','filter-resolution','include-subfolders'])$(id).onchange=()=>applyBrowseFilters();
$('reset-filters').onclick=()=>{$('media-kind').value=$('filter-year').value=$('filter-genre').value=$('filter-duration').value=$('filter-resolution').value='';$('media-order').value='recent';reviewSpaceSort=false;applyBrowseFilters();};
$('manage-toggle').onclick=()=>{if(busy)return;manage=!manage;selected.clear();render();};$('select-page').onclick=()=>{if(busy)return;const pending=pageItems.filter(item=>!selected.has(item.id)),room=200-selected.size;for(const item of pending.slice(0,room))selected.add(item.id);syncSelection();if(pending.length>room)message('已达到200项选择上限，请分批处理。');};$('invert-page').onclick=()=>{if(busy)return;const ids=[...new Set(pageItems.map(item=>item.id))],additions=ids.filter(id=>!selected.has(id));for(const id of ids)selected.delete(id);const room=200-selected.size;for(const id of additions.slice(0,room))selected.add(id);syncSelection();if(additions.length>room)message('已达到200项选择上限，请分批处理。');};$('clear-selection').onclick=()=>{if(busy)return;selected.clear();syncSelection();};
async function changeCollectionMembership(remove=false){
  if(busy||!selected.size||(remove&&(!collection||globalSearch())))return;
  const id=remove?collection:$('target-collection').value,entry=catalog.state.collections[id];if(!entry)return;
  const ids=[...selected],name=entry.name,control=$(remove?'remove-collection':'add-collection');
  control.textContent=remove?'正在移出…':'正在加入…';
  try{if(await update({action:'members',id,ids,...(remove?{remove:true}:{})})){
    if(remove&&collection===id&&!globalSearch()){for(const selectedId of ids)selected.delete(selectedId);syncSelection();}
    message('已将 '+ids.length+' 项媒体'+(remove?'移出':'加入')+'合集“'+name+'”，原文件位置不变。','success');
  }}finally{control.textContent=remove?'移出合集':'加入合集';}
}
$('add-collection').onclick=()=>changeCollectionMembership();$('remove-collection').onclick=()=>changeCollectionMembership(true);
$('delete-selected').onclick=()=>{if(busy||!manage||!mediaAccess.available||catalog.restored)return;const ids=centerMediaIds(catalog.items.filter(item=>selected.has(item.id)));if(!ids.length)return;if(ids.length>200){message('所选作品包含超过200个文件，请减少选择后预览。');return;}openFileReview('delete',ids);};
$('compare-selected').onclick=()=>{const chosen=[...selected].map(id=>byId.get(id)).filter(Boolean);if(chosen.length===2&&chosen.every(item=>item.kind==='photo'&&item.files.length===1))openFileReview('compare',centerMediaIds(chosen));};

$('media-detail').addEventListener('close',()=>{
  const last=detailSequence[detailIndex],sameContext=detailOriginKey===positionKey(),inGrid=globalSearch()||(view!=='home'&&view!=='review'&&!(view==='resources'&&!directory)&&!(view==='collections'&&!collection&&!album&&!submittedQuery)&&!(view==='tags'&&!tag&&!submittedQuery));
  detailEpoch++;disposeDetail();centerOverlay(false);detailOriginKey='';
  if(last?.kind!=='photo'||!sameContext||!inGrid)return;
  const index=visible.findIndex(item=>item.id===last.id);if(index<0)return;const targetPage=Math.floor(index/galleryPageSize);if(targetPage===page)return;
  page=targetPage;render();scrollBrowse();const card=$('center-content').querySelector?.('.card[data-media-id="'+last.id+'"]');card?.scrollIntoView?.({block:'center'});
});$('detail-close').onclick=()=>$('media-detail').close();$('media-detail').addEventListener('keydown',event=>{if(['INPUT','TEXTAREA','SELECT'].includes(event.target.tagName)||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;const item=detailSequence[detailIndex];if(item?.kind!=='photo')return;if(event.key==='ArrowRight'&&detailIndex<detailSequence.length-1){event.preventDefault();moveDetail(1);}else if(event.key==='ArrowLeft'&&detailIndex>0){event.preventDefault();moveDetail(-1);}});
const dashboardLink=document.querySelector?.('nav[aria-label="报告导航"] a');
let announcedView='';
function announceCenterView(){
  if(location.hash!=='#'+view&&window.history?.replaceState)window.history.replaceState(null,'','#'+view);
  if(announcedView===view)return;announcedView=view;
  if(window.parent&&window.parent!==window&&dashboardLink)window.parent.postMessage({type:'media-context',view},new URL(dashboardLink.href).origin);
}

function switchCenterView(next){if(window.parent!==window&&dashboardLink)window.parent.postMessage({type:'media-navigate',view:next},new URL(dashboardLink.href).origin);else{location.hash='#'+next;navigate();}}
if(window.parent!==window&&dashboardLink){$('center-rescan').hidden=false;$('center-rescan').onclick=()=>{window.parent.postMessage({type:'media-rescan'},new URL(dashboardLink.href).origin);message(catalog?.unified_library?'已打开扫描范围选择，请勾选目录并点击“开始只读扫描”。':'已请求重新扫描当前资料库的来源目录；扫描期间可继续浏览。');};}
$('center-prev').onclick=()=>turnPage(-1);$('center-next').onclick=()=>turnPage(1);
let centerRefreshPending=null;
$('center-refresh').onclick=()=>{
  if(centerRefreshPending)return centerRefreshPending;
  const control=$('center-refresh');control.disabled=true;control.textContent='正在刷新…';control.setAttribute('aria-busy','true');
  centerRefreshPending=(async()=>{
    for(const [id,job]of previewWork)if(job.state==='failed')previewWork.delete(id);previewStatus();let failure='';
    if(catalog?.missing_files){try{await request('api/media/availability/recheck',{});}catch(error){failure='无法重新检查暂时隐藏的文件：'+error.message;}}
    const refreshed=await load();if(failure)message(failure);return refreshed;
  })().finally(()=>{centerRefreshPending=null;control.disabled=false;control.textContent='刷新页面';control.setAttribute('aria-busy','false');});
  return centerRefreshPending;
};
function navigate(next=location.hash.slice(1),targetDirectory=''){
  view=titles[next]?next:'home';resetSearch();$('search-scope').value='view';
  $('media-kind').value=$('filter-year').value=$('filter-genre').value=$('filter-duration').value=$('filter-resolution').value='';
  $('media-order').value='recent';$('include-subfolders').checked=false;manage=false;resetLocation();
  directory=targetDirectory;
  if($('media-detail').open)$('media-detail').close();
  render();if(targetDirectory)scrollBrowse();
}
window.addEventListener('hashchange',()=>navigate());navigate();
// The cross-scan gallery opens only a recorded media id in its own report.
// Do not interrupt a user who navigated or started editing while loading.
const initialView=view,requestedFile=location.search?new URLSearchParams(location.search).get('open_file'):'';
load().then(result=>{if(!result||!requestedFile||!/^[0-9a-f]{64}$/.test(requestedFile)||view!==initialView||busy||manage||selected.size||reviewSelected.size||$('media-detail').open||$('collection-form').open)return;const item=catalog.items.find(media=>media.files.some(file=>file.id===requestedFile));if(item)openDetail(item,[item]);else message('该文件已不在这份扫描结果中，请刷新或重新扫描。');});
}
