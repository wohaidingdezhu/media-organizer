let pictureView,pictureError='',pictureSession=0;
const pictureFailures=new Set(),pictureOriginalPending=new Set();
function setPictureError(message){
  pictureError=message||'';
  if(pictureView)syncPictureViewer();
}
async function previewTrashItem(item){
  if(saving||operating)return;
  if(!mediaAvailable||mediaIds[item.path]!==item.id||handledTrash.has(item.path)){error('此文件暂不能清理，请重新扫描或检查操作记录。');return;}
  const session=pictureSession;
  const result=await previewOperation('trash',false,false,false,[item.id]);
  if(result?.error&&session===pictureSession&&!$('execution').open&&$('picture-viewer').open)setPictureError(result.error);
}

// 页面只提供数据和回写入口。弹窗组件与请求状态都在 frontend/bundle-review* 中。
let bundleReview;
function openBundleReview(item){
  if(!bundleReview){
    bundleReview=mountBundleReview($('bundle-review-dialog'),{
      snapshot:()=>({report:data,mediaIds,handledTrash,saving,operating}),
      lookup:managementItemsFor,
      readAudit:route=>api(route),
      readPlan:()=>request(),
      setBusy(value){saving=value;render();},
      apply:applyBundleSelection,
      formatSize:fileSize,
      names,
    });
  }
  return bundleReview.open(item);
}

function applyBundleSelection(report,items,kind){
  data=report;
  selected=new Set(items.map(item=>item.id));
  buildFolders();
  // 清掉旧筛选，避免勾选成功后仍看不到跨目录的组员。
  for(const id of filters)browse[id]='';
  wallUsers.reset();
  browse.kind=kind;
  browse.risk='selected';
  if(kind==='视频')browse['view-mode']='list';
  page=0;
  $('notice').textContent=`已勾选本组 ${items.length} 项${kind}，替换之前的勾选。请核对归属与分类目录，再纳入计划。附属文件须另行整组预览确认。`;
}

function photoPreviewSource(id){const preview=photos.get(id)?.preview;return /^previews\/[A-Za-z0-9_-]+\.png$/.test(preview||'')?preview:'';}
const workspaceMediaActions = {
  formatSize: bytes => fileSize(bytes),
  owner: item => wallUsers.label([item.path]),
  open: (item, action) => openMedia(item, action),
  trash: item => previewTrashItem(item),
  bundle: item => openBundleReview(item),
  edit: item => openEditor(item),
  reset(item) {
    if (pageItems.includes(item) && item.target_edited && !handledTrash.has(item.path)) {
      return changeTarget(item.id, null);
    }
  },
  preview: item => viewPictures([item]),
  removeCandidate: id => mutateBasket('remove', [id]),
  select(item, checked) {
    if (saving || operating || handledTrash.has(item.path)) return;
    if (checked) selected.add(item.id);
    else selected.delete(item.id);
    refreshWorkspaceSelection();
  },
};
function refreshWorkspaceSelection() {
  if (browse.risk === 'selected') {
    render();
    return;
  }
  renderWorkspaceMedia();
  updateSelection();
}
function setPageSelection(checked) {
  if (saving || operating) return;
  for (const item of pageItems) {
    if (handledTrash.has(item.path)) continue;
    if (checked) selected.add(item.id);
    else selected.delete(item.id);
  }
  refreshWorkspaceSelection();
}
let updateWorkspaceMedia;
function renderWorkspaceMedia() {
  if (!updateWorkspaceMedia) updateWorkspaceMedia = mountWorkspaceMedia({table: $('rows'), wall: $('photo-wall')}, workspaceMediaActions);
  updateWorkspaceMedia(pageItems, {
    revision: data?.revision,
    available: mediaAvailable,
    ids: mediaIds,
    names,
    photos,
    selected: new Set(selected),
    handled: handledTrash,
    copied: handledCopy,
    basket: basketIds,
    basketWritable: basketReady && !saving && !operating && !basketLoading,
    busy: saving || operating,
    opening: new Map(mediaOpenPending),
    saving,
  }, browse['view-mode'] === 'wall');
}
function viewPictures(items,{copies=false,sequence=visible}={}){
  if(!items.length)return;pictureSession++;pictureFailures.clear();pictureCopies=copies;pictureCompare=!copies&&items.length===2;
  pictureSequence=pictureCompare?[...items]:photoBrowseSequence(sequence,items[0]);
  pictureIndex=pictureCompare?0:Math.max(0,pictureSequence.findIndex(item=>item.id===items[0].id));
  renderPictureViewer();if(!$('picture-viewer').open){$('picture-viewer').showModal();syncBrowseControls();}
}
function syncPictureViewer(){
  if(!pictureView)pictureView=mountPictureViewer($('picture-viewer'),{
    previous:()=>turnPicture(-1),next:()=>turnPicture(1),close:()=>$('picture-viewer').close(),
    previewError:(key,session)=>{if(session===pictureSession){pictureFailures.add(key);syncPictureViewer();}},
    trash:previewTrashItem,
    copy:(item,action,button)=>{
      const session=pictureSession;setPictureError('');
      return openOrganizedCopy(item,action,button,message=>{
        if(session===pictureSession&&$('picture-viewer').open)setPictureError(message);
      });
    },
    original:async(item,button)=>{
      if(saving||operating||!mediaAvailable||pictureOriginalPending.has(item.id)||(typeof mediaOpenPending!=='undefined'&&mediaOpenPending.has(item.id))||mediaIds[item.path]!==item.id||handledTrash.has(item.path))return;
      const session=pictureSession;pictureOriginalPending.add(item.id);setPictureError('');
      try{await openMedia(item,'open',button,message=>{
        if(session===pictureSession&&$('picture-viewer').open)setPictureError(message);
      });}
      finally{pictureOriginalPending.delete(item.id);syncPictureViewer();}
    },
  });
  const items=(pictureCompare?pictureSequence:[pictureSequence[pictureIndex]]).filter(Boolean);
  pictureView({copies:pictureCopies,compare:pictureCompare,index:pictureIndex,total:pictureSequence.length,
    session:pictureSession,error:pictureError,busy:saving||operating,
    items:items.map(item=>{
      const preview=photoPreviewSource(pictureCopies?mediaIds[item.path]:item.id),key=item.id+'\0'+preview;
      return {item,key,preview,failed:pictureFailures.has(key),size:fileSize(item.bytes),
        month:photos.get(item.id)?.month||'日期未提供',handled:handledTrash.has(item.path),
        hasOriginal:mediaIds[item.path]===item.id,originalAvailable:!pictureCopies&&mediaAvailable&&mediaIds[item.path]===item.id,
        canTrash:!pictureCopies&&mediaAvailable&&mediaIds[item.path]===item.id&&!handledTrash.has(item.path),
        pending:pictureCopies?(typeof organizedCopyPending==='function'&&organizedPendingActions.get(item.id)):
          (typeof mediaOpenPending!=='undefined'&&mediaOpenPending.get(item.id))||(pictureOriginalPending.has(item.id)?'open':'')};
    }),
  });
}
function renderPictureViewer(preserveError=false){
  if(!preserveError)pictureError='';
  syncPictureViewer();
}
function turnPicture(step){if(pictureCompare)return;const next=pictureIndex+step;if(next<0||next>=pictureSequence.length)return;pictureIndex=next;pictureSession++;renderPictureViewer();}
function syncBrowseControls(){
  bundleReview?.refresh();
  if(typeof syncExecutionControls==='function')syncExecutionControls();
  if(typeof syncOrganizedCards==='function')syncOrganizedCards();
  if(typeof syncQuickIssueControls==='function')syncQuickIssueControls();
  batchFolder?.refresh();
  if(pictureView)syncPictureViewer();
}
$('picture-viewer').addEventListener('keydown',event=>{if(pictureCompare||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||['INPUT','TEXTAREA','SELECT'].includes(event.target.tagName))return;if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();turnPicture(event.key==='ArrowLeft'?-1:1);}});
$('picture-viewer').addEventListener('close',()=>{pictureSession++;pictureSequence=[];pictureIndex=0;pictureCopies=false;pictureCompare=false;pictureFailures.clear();setPictureError('');});
function resetBrowseFilters(){
  if(saving)return;
  for(const id of filters)browse[id]='';
  wallUsers.reset();
  folderBrowser.reset();
  if(browse['view-mode']==='wall')browse.kind='照片';
  page=0;
  selected.clear();
  $('notice').textContent='已重置筛选，勾选项已清空。';
  render();
}
let batchFolder;
function openBatchFolder(){
  if(saving||operating||!selected.size||selected.size>200)return;
  const items=managementItemsFor(data.items,selected);
  if(items.length!==selected.size)return;
  if(!batchFolder){
    batchFolder=mountBatchFolder($('batch-folder-dialog'),{
      busy:()=>saving||operating,
      matches(items){
        if(!data||items.length!==selected.size)return false;
        const current=managementItemsFor(data.items,selected);
        return current.length===items.length&&items.every((item,i)=>
          item.id===current[i].id&&item.path===current[i].path&&!handledTrash.has(item.path));
      },
      setBusy(value){saving=value;render();},
      request:(body,signal)=>request(body,signal),
      apply:applyFolderPlan,
    });
  }
  // “根目录”是筛选标签，不能把它当成计划中的真实目录名。
  const folders=new Set(items.map(item=>item.selectable
    ? item.suggested_path.slice(0,Math.max(0,item.suggested_path.lastIndexOf('/'))) : ''));
  batchFolder.open(items,folders.size===1?[...folders][0]:'');
}

function applyFolderPlan(report,ids,changed){
  data=report;
  selected=new Set(ids);
  buildFolders();
  wallUsers.reset();
  folderBrowser.reset();
  for(const id of filters)browse[id]='';
  browse.risk='selected';
  if(browse['view-mode']==='wall')browse.kind='照片';
  page=0;
  $('notice').textContent=`已保存 ${changed} 项分类调整。请核对并纳入计划，再预览复制；原件不变。`;
}
function compareSelected(){
  if(saving||operating||selected.size!==2)return;
  const pair=managementItemsFor(data.items,selected,{reportOrder:true});
  if(pair.length===2&&pair.every(item=>item.kind==='照片'))viewPictures(pair);
}
function clearSelectionForScope(){
  selected.clear();
  if(browse.risk==='selected'){
    browse.risk='';
    $('notice').textContent='筛选范围已改变，已清空勾选并退出“只看当前勾选”。';
  }
}
function workspaceQuery(text){
  return text.trim().toLocaleLowerCase();
}
function changeBrowseFilter(id,value){
  if(saving||browse[id]===value)return;
  // 用户可能只是在编辑空格或大小写。保持输入框原文，避免清空勾选和重新扫描列表。
  if(id==='search'&&workspaceQuery(value)===workspaceQuery(browse.search)){
    browse.search=value;
    workspaceControls.filters(browse,choices,saving);
    return;
  }
  browse[id]=value;
  page=0;
  // 只切换布局或排序时，保留跨页勾选。照片墙不能隐藏仍被勾选的视频。
  if(id==='view-mode'){
    if(value==='wall'&&browse.kind!=='照片'){
      browse.kind='照片';
      clearSelectionForScope();
    }
  }else{
    if(id==='kind'&&value!=='照片'){
      browse['view-mode']='list';
      browse['photo-month']='';
    }
    if(id==='risk'&&['copied','trashed','selected','basket'].includes(value))browse.state='';
    if(id!=='sort'&&!(id==='risk'&&value==='selected'))clearSelectionForScope();
  }
  render(id);
}
function optionsFor(values,label){
  const limited=[...values].filter(Boolean).sort().slice(0,1000);
  return [['',label],...limited.map(value=>[value,value])];
}
async function api(route,body,signal){
  const options=body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{};
  if(signal)options.signal=signal;
  const response=await fetch(route,options);
  const result=await response.json();
  if(!response.ok)throw new Error(result.error||'请求失败');
  return result;
}
async function checkDisks(){try{const result=await api('api/roots');$('disk-status').replaceChildren();for(const root of result.roots)$('disk-status').append(make('p','',`${root.status==='available'?'来源可访问':'来源不可访问（磁盘未连接、文件夹移走或权限问题）'}：${root.path}`));}catch(err){$('disk-status').textContent=err.message;}}
$('check-disks').onclick=checkDisks;
async function loadExtras(){const results=await Promise.allSettled([api('api/photos'),api('api/changes')]);if(results[0].status==='fulfilled'){const items=results[0].value.items;photos=new Map(items.map(item=>[item.id,item]));choices.month=optionsFor(new Set(items.map(item=>item.month)),'全部照片年月');render();renderOrganizedResults();if($('picture-viewer').open)renderPictureViewer(true);}else error('照片清单读取失败：'+results[0].reason.message);if(results[1].status==='fulfilled'){const result=results[1].value;const labels={added:'新增',changed:'发生变化',absent:'本次未扫描到'};$('changes-list').replaceChildren();$('changes-list').append(make('p','',result.message||`对比 ${result.previous_created_at}：新增 ${result.counts.added} · 变化 ${result.counts.changed} · 本次未扫描到 ${result.counts.absent}`));for(const item of result.items.slice(0,200))$('changes-list').append(make('p','path',labels[item.state]+'：'+item.path));if(result.items.length>200)$('changes-list').append(make('p','','仅展示前 200 项。'));}else $('changes-list').textContent='比较失败：'+results[1].reason.message;checkDisks();refreshOperations();refreshBasket();}
$('choose-destination').onclick=async()=>{
  if(operating||saving)return;
  const button=$('choose-destination'),label=button.textContent;
  saving=true;error();button.textContent='正在选择目标…';render();
  try{
    const result=await api('api/operations/destination',{});
    if(result.destination)$('destination').value=result.destination;
  }catch(err){error(err.message);}
  finally{saving=false;button.textContent=label;render();}
};
let executionPage=0, executionRowsView, executionControlsView;
let executionConfirmed=false,executionSubmitting=false,confirmationRefresh=null;
// Cancelling abandons only this check; its response must not affect a later dialog.
let executionChecking=false,executionCheckRevision=0,executionCheckTimer=null,executionCheckCancel=null,executionCheckMode='',executionWaiting='';
function clearExecutionWait(){
  if(executionCheckTimer!==null&&typeof clearInterval==='function')clearInterval(executionCheckTimer);
  executionCheckTimer=null;executionCheckCancel=null;executionWaiting='';
}
function previewScopeChanged(result){
  // 主清单预览核对请求时的完整勾选。单项和重复组预览只看各自的处理记录。
  const ids=result.selectionIds;
  if(ids)return ids.length!==selected.size||ids.some(id=>!selected.has(id));
  if(!result.directTrash)return false;
  const keeper=result.directTrash.keeper;
  return (keeper&&handledTrash.has(keeper.path))||result.items.some(item=>handledTrash.has(item.path));
}
function syncExecutionControls(){
  if(!executionControlsView)executionControlsView=mountExecutionControls($('execution-controls'),{
    previous:()=>changeExecutionPage(-1),next:()=>changeExecutionPage(1),
    confirm:checked=>{
      if(executionSubmitting||executionChecking||confirmationRefresh||saving||operating||!executionPreview?.token)return;
      executionConfirmed=checked;syncExecutionControls();
    },
    cancel:()=>cancelExecution(),submit:()=>submitExecution(),
  });
  const result=executionPreview,pages=Math.max(1,Math.ceil(((result?.items?.length||0)+(result?.skipped?.length||0))/100));
  if(!executionSubmitting&&result?.token&&previewScopeChanged(result)){
    // 旧清单即使稍后重新匹配，也必须由用户重新发起预览。
    result.token=null;
    result.scopeChanged=true;
    executionConfirmed=false;
  }
  executionControlsView({busy:saving||operating||!!confirmationRefresh,submitting:executionSubmitting,checking:executionChecking,waiting:executionWaiting,confirmed:executionConfirmed,
    hasPreview:!!result,available:!!result?.token,scopeChanged:!!result?.scopeChanged,page:executionPage,pages,
    pageLabel:executionChecking?'正在核对确认清单…':`确认清单第 ${executionPage+1}/${pages} 页 · 共 ${result?.items?.length||0} 项${result?.mode==='trash'?'待清理':'复制'}、${result?.skipped?.length||0} 项未加入`});
}
function renderExecutionPreview(){
  const result=executionPreview||(executionChecking?{items:[],skipped:[]}:null);if(!result)return;
  const pages=Math.max(1,Math.ceil((result.items.length+(result.skipped||[]).length)/100));
  executionPage=Math.max(0,Math.min(executionPage,pages-1));
  if(!executionRowsView)executionRowsView=mountExecutionPreview($('execution-items'));
  executionRowsView({preview:result,keeper:result.directTrash?.keeper?.path||'',page:executionPage});
  syncExecutionControls();
}
function changeExecutionPage(change){
  if(!executionPreview||executionSubmitting||saving||operating)return;
  executionPage+=change;renderExecutionPreview();$('execution-items').scrollTop=0;
}
async function previewOperation(mode,bundle=false,photoBundle=false,quick=false,explicitIds=null,keeper=null){
  if(executionSubmitting||executionChecking||operating||saving||!quick&&!(explicitIds?explicitIds.length:selected.size))return;
  // 单项或整组预览与主清单独立。只在当前请求成功后，才把范围绑定到对应的确认令牌。
  const directTrash=mode==='trash'&&explicitIds?{ids:[...explicitIds],keeper}:null;
  const revision=++executionCheckRevision,began=Date.now();
  executionChecking=true;executionCheckMode=mode;executionPreview=null;executionConfirmed=false;executionPage=0;
  saving=true;error();$('notice').textContent='正在检查文件和目标位置…';
  $('execution-title').textContent='正在核对文件和目标位置';
  $('execution-summary').textContent=quick?'正在核对本次整理范围…':`${explicitIds?.length||selected.size} 个文件 · 正在核对`;
  $('execution-help').textContent='当前只读核对，尚未执行复制或回收。可取消等待并保留勾选；后台只读核对可能继续完成。';
  const waiting=()=>{
    if(revision!==executionCheckRevision||!executionChecking)return;
    executionWaiting=`正在核对 · 已等待 ${Math.floor((Date.now()-began)/1000)} 秒。大文件完整校验可能较慢；可取消等待，勾选会保留。`;
    syncExecutionControls();
  };
  try{
    render('controls-only');renderExecutionPreview();waiting();
    if(typeof setInterval==='function')executionCheckTimer=setInterval(waiting,1000);
    if(!$('execution').open)$('execution').showModal();
    if(revision!==executionCheckRevision||!executionChecking)return {cancelled:true};
    const abandoned=Symbol('cancelled-preview');
    const cancelled=new Promise(resolve=>{executionCheckCancel=()=>resolve(abandoned);});
    const payload=quick?{destination:quick.destination.trim(),all_batches:quick.all_batches}:{
      mode,bundle,photo_bundle:photoBundle,ids:directTrash?.ids||explicitIds||[...selected],
      destination:$('destination').value.trim(),
    };
    const route=quick?'api/operations/quick-preview':'api/operations/preview';
    const result=await Promise.race([api(route,payload),cancelled]);
    if(result===abandoned||revision!==executionCheckRevision||!executionChecking)return {cancelled:true};
    if(mode==='trash')verifyTrashPreview(result,payload.ids,mediaIds);
    else {
      const rows=managementItemsFor(data?.items||[],quick?selected:new Set(payload.ids));
      verifyCopyPreview(result,payload,rows);
    }
    executionChecking=false;
    clearExecutionWait();
    const selectionIds=quick||explicitIds?null:payload.ids;
    executionPreview={...result,directTrash,selectionIds};
    $('execution-help').textContent=mode==='trash'?'只将清单中的文件移到系统废纸篓 / 回收站，可恢复。其他文件保持原位置；若中途失败，停止后续项，请查看操作记录。':'只复制清单中的文件并保留原件；若中途失败，保留已成功项并停止后续项，请查看操作记录。';
    $('execution-title').textContent=quick?'确认省心整理（复制并保留原件）':photoBundle?'确认照片和配套文件整组复制':bundle?'确认影片和附件整组复制':mode==='copy'?'确认复制到分类目录':'确认移到废纸篓 / 回收站';
    $('execution-summary').textContent=`${executionPreview.items.length} 个文件 · ${fileSize(executionPreview.bytes)} · ${mode==='copy'?'复制后保留原件，目标副本使用 SHA-256 校验':'移到系统废纸篓 / 回收站，可通过文件管理器恢复'}`;
    executionPage=0;executionConfirmed=false;renderExecutionPreview();
    if(quick&&typeof updateQuickIssues==='function')updateQuickIssues(executionPreview);
    $('notice').textContent='检查完成，请核对整份清单；可翻页查看全部确认项。';
  }catch(err){
    if(revision!==executionCheckRevision)return {cancelled:true};
    executionPreview=null;$('execution').close();error(err.message);$('notice').textContent='检查未完成，勾选已保留；处理原因后可重新预览。';
    return {error:err.message};
  }finally{
    if(revision===executionCheckRevision){executionChecking=false;clearExecutionWait();saving=false;render('controls-only');syncExecutionControls();}
  }
}
$('copy-files').onclick=()=>previewOperation('copy');
$('copy-bundles').onclick=()=>previewOperation('copy',true);
$('copy-photo-bundles').onclick=()=>previewOperation('copy',false,true);
function notifyReview(type,detail){if(typeof CustomEvent==='function'&&typeof window!=='undefined'&&typeof window.dispatchEvent==='function')window.dispatchEvent(new CustomEvent(type,{detail}));}
function cancelPreview(){
  const checking=executionChecking,mode=executionPreview?.mode||(checking?executionCheckMode:''),cancelCheck=executionCheckCancel;
  executionCheckRevision++;executionChecking=false;clearExecutionWait();
  cancelCheck?.();
  executionPreview=null;executionConfirmed=false;executionPage=0;
  if(checking){saving=false;render('controls-only');}
  $('notice').textContent='已取消预览，未执行文件操作。';syncExecutionControls();
  if(mode)notifyReview('media-review-cancelled',{mode});
}
function cancelExecution(){
  if(executionSubmitting)return;
  cancelPreview();$('execution').close();
}
$('execution').addEventListener('cancel',event=>{event.preventDefault();cancelExecution();});
// Keep the submitting dialog open when native Escape is pressed repeatedly.
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&executionSubmitting&&$('execution').open)event.preventDefault();
},true);
let submittedOperationId='';
async function submitExecution(){
  if(!executionPreview?.token||!executionConfirmed||executionSubmitting||confirmationRefresh||operating||saving)return;
  if(previewScopeChanged(executionPreview)){syncExecutionControls();return;}
  const {token,directTrash,quick,items}=executionPreview;
  executionSubmitting=true;saving=true;operating=true;monitorRevision++;clearTimeout(operationTimer);render('controls-only');
  syncExecutionControls();
  try{
    const started=await api('api/operations/start',{token});
    if(typeof started?.id!=='string'||!/^[a-f0-9]{24}$/.test(started.id))throw Error('未收到有效的操作编号');
    submittedOperationId=started.id;
    if(directTrash){
      for(const id of directTrash.ids)selected.delete(id);
      // 保留项不发送给回收站，也不让它留在主清单的下一批待清理选择中。
      if(directTrash.keeper)selected.delete(directTrash.keeper.id);
    }else if(quick){
      // 省心整理可能跳过重名文件或只处理第一批，保留其余跨页勾选。
      if(selected.size)for(const item of items)selected.delete(item.id);
    }else{
      selected.clear();
    }
    if(!selected.size&&browse.risk==='selected')browse.risk='';
    $('notice').textContent='操作已开始，请保持本机服务运行，完成后重新扫描。';
  }catch(err){
    error('启动请求未确认：'+err.message+'。正在读取操作记录，请勿重复执行。');
  }finally{
    executionPreview=null;executionConfirmed=false;executionSubmitting=false;$('execution').close();saving=false;operating=true;
    syncExecutionControls();refreshOperations();
  }
}
function activeOperation(job){return ['running','external_running'].includes(job.status);}
const operationViews=new Map();
function operationItemState(job,item){
  if(item.status==='processing')return activeOperation(job)?'processing':'attention';
  return ['failed','unknown'].includes(item.status)?'attention':item.status;
}
function operationItemText(job,item){
  const labels={success:'成功',cancelled:'已取消，原件保留',pending:activeOperation(job)?'尚未开始':'未处理（原位置保留）',failed:'失败',unknown:'结果未确认'};
  const label=item.status==='processing'?(activeOperation(job)?`正在${({copying:'复制',verifying:'校验副本',verified:'完成校验'})[item.phase]||'处理'}${job.mode==='copy'?'（'+fileSize(item.processed_bytes||0)+' / '+fileSize(item.bytes||0)+'）':''}`:'处理结果待确认'):labels[item.status]||'结果待核对';
  return `${label}：${item.role?'['+item.role+'] ':''}${item.path}\n→ ${item.trashed_path||item.target}${item.error?'\n'+item.error:''}`;
}
function renderOperationView(view){
  const query=view.query.trim().toLocaleLowerCase(),status=view.filterStatus;
  const active=activeOperation(view.job),cached=view.filtered;
  if(!cached||cached.records!==view.records||cached.query!==query||cached.status!==status||cached.active!==active){
    const rows=!status&&!query?view.records:view.records.filter(item=>(!status||operationItemState(view.job,item)===status)&&(!query||(item.path+' '+item.target+' '+(item.trashed_path||'')+' '+(item.error||'')).toLocaleLowerCase().includes(query)));
    view.filtered={records:view.records,query,status,active,rows};
  }
  const rows=view.filtered.rows;
  const pages=Math.max(1,Math.ceil(rows.length/50));view.page=Math.max(0,Math.min(view.page,pages-1));
  view.pages=pages;
  view.renderer.render({id:view.job.id,job:view.job,counts:view.counts,active:activeOperation(view.job),
    current:view.current,canReview:view.canReview,busy:operating||saving,stopping:!!view.stopping,
    recovering:!!view.recoveryRequest,recovery:view.recovery,recoveryPage:view.recoveryPage,
    rows:rows.slice(view.page*50,(view.page+1)*50).map(item=>({path:item.path,
      attention:operationItemState(view.job,item)==='attention',text:operationItemText(view.job,item)})),
    query:view.query,filter:view.filterStatus,page:view.page,pages,total:view.records.length,matching:rows.length});
}
function operationCard(job){
  let view=operationViews.get(job.id);
  if(!view){
    view={page:0,query:'',filterStatus:'',recoveryPage:0,box:make('div','operation')};
    view.renderer=mountOperationCard(view.box,{
      search:value=>{view.query=value;view.page=0;renderOperationView(view);},
      filter:value=>{view.filterStatus=value;view.page=0;renderOperationView(view);},
      previous:()=>{if(view.page>0){view.page--;renderOperationView(view);}},
      next:()=>{if(view.page+1<view.pages){view.page++;renderOperationView(view);}},
      attention:()=>{view.filterStatus='attention';view.query='';view.page=0;renderOperationView(view);},
      stop:async()=>{
        if(view.stopping||view.job.stop_requested||!activeOperation(view.job))return;
        view.stopping=true;operationCard(view.job);
        try{await stopOperation(view.job.id);}
        finally{view.stopping=false;if(operationViews.get(view.job.id)===view)operationCard(view.job);}
      },
      review:()=>reviewRemaining(view.job.id),
      cancelReview:()=>{
        if(!view.recoveryRequest)return;
        view.recovery={cancelled:true};
        view.recoveryRequest.abort();
      },
      previousRecovery:()=>{if(view.recoveryPage>0){view.recoveryPage--;renderOperationView(view);}},
      nextRecovery:()=>{if((view.recoveryPage+1)*50<(view.recovery?.advice?.skipped.length||0)){view.recoveryPage++;renderOperationView(view);}},
    });
    operationViews.set(job.id,view);
  }
  view.job=job;
  const active=activeOperation(job);
  const started=new Set(job.items.map(item=>item.path)),pending=(job.planned_items||[]).filter(item=>!started.has(item.path));
  view.records=[...job.items,...pending.map(item=>({...item,status:'pending'}))];
  const counts={success:0,attention:0,processing:0,pending:0,cancelled:0};for(const item of view.records)counts[operationItemState(job,item)]++;
  view.counts=counts;
  const current=active?job.items.find(item=>item.status==='processing'):null;
  view.current=current?operationItemText(job,current):'';
  view.canReview=!job.bundle&&!job.quick&&['cancelled','stopped'].includes(job.status)&&!job.error&&!!job.planned_items&&!!(pending.length||counts.cancelled);
  if(!view.canReview||operating)view.recoveryRequest?.abort();
  renderOperationView(view);return view.box;
}
function renderOperationCards(result){
  const log=$('operation-log');if(log&&((result.warnings||[]).length||result.jobs.some(activeOperation)))log.open=true;
  const parent=$('operations'),keys=new Set(result.jobs.map(job=>job.id));
  for(const [key,view] of operationViews)if(!keys.has(key)){
    view.recoveryRequest?.abort();
    view.renderer.dispose();operationViews.delete(key);
  }
  const desired=[...(result.warnings||[]).map(warning=>make('p','warning',warning)),...result.jobs.map(operationCard)];
  if(!desired.length)desired.push(make('p','','本次扫描还没有文件操作记录。'));
  for(const child of [...parent.children])if(!desired.includes(child))child.remove();
  desired.forEach((child,index)=>{if(parent.children[index]!==child)parent.insertBefore(child,parent.children[index]||null);});
}
function matchesRecovery(job,advice){
  const planned=job.planned_items;
  if(advice?.mode!==job.mode||!Array.isArray(advice.ids)||!Array.isArray(advice.skipped)||
      !planned?.length||planned.length>200||planned.length!==job.total||
      advice.ids.length+advice.skipped.length!==planned.length)return false;

  // 待勾选与跳过两份清单必须恰好覆盖原批次。不能用缺项或重复项的响应替换跨页勾选。
  const remaining=new Set(planned.map(item=>item.path));
  for(const item of advice.skipped){
    if(!remaining.delete(item?.path)||typeof item.reason!=='string'||!item.reason.trim())return false;
  }
  if(!advice.ids.length)return !remaining.size;
  const ids=new Set(advice.ids);
  if(!mediaAvailable||ids.size!==advice.ids.length)return false;
  const rows=managementItemsFor(data.items,ids);
  if(rows.length!==ids.size)return false;
  const ineligible=new Set(job.items.filter(item=>item.status!=='cancelled').map(item=>item.path));
  for(const item of rows){
    if(!remaining.delete(item.path)||mediaIds[item.path]!==item.id||ineligible.has(item.path)||
        handledTrash.has(item.path)||handledCopy.has(item.path))return false;
  }
  return !remaining.size;
}
function syncRecoveryCards(){
  // 只刷新可以发起核对的按钮，复用明细与搜索结果。
  for(const view of operationViews.values())if(view.canReview)renderOperationView(view);
}
async function reviewRemaining(id){
  const view=operationViews.get(id);
  if(operating||saving||!data||!view||!view.canReview||view.recoveryRequest)return;
  let showSelection=false;
  const request=new AbortController();
  // 只取消这次只读核对。即使底层请求没有及时结束，也能释放界面并忽略迟到的结果。
  const cancelled=new Promise(resolve=>request.signal.addEventListener('abort',()=>resolve(null),{once:true}));
  saving=true;view.recoveryRequest=request;view.recovery=null;view.recoveryPage=0;
  try{
    error();render('controls-only');syncRecoveryCards();
    const advice=await Promise.race([api('api/operations/'+id+'/remaining',undefined,request.signal),cancelled]);
    if(request.signal.aborted||operationViews.get(id)!==view||!view.canReview||operating)return;
    if(!matchesRecovery(view.job,advice))
      throw Error('未处理项与当前清单或批次记录不匹配，已保留原勾选。请刷新操作记录后重新核对。');
    const guidance=advice.mode==='trash'?'请核对原文件，再重新预览并确认移到废纸篓 / 回收站。':'请核对分类位置与目标文件夹，再重新预览确认。';
    const message=advice.ids.length
      ?`已勾选 ${advice.ids.length} 项，跳过 ${advice.skipped.length} 项。${guidance}`
      :`本批次跳过 ${advice.skipped.length} 项，没有可继续勾选的文件。已保留当前勾选和筛选。`;
    view.recovery={advice,message};
    $('notice').textContent=message;
    if(!advice.ids.length)return;
    wallUsers.reset();folderBrowser.reset();
    selected=new Set(advice.ids);
    showSelection=true;
    for(const filter of filters)browse[filter]='';
    browse.risk='selected';browse['view-mode']='list';page=0;
  }catch(err){
    if(!request.signal.aborted&&operationViews.get(id)===view){
      view.recovery={error:err.message};error(err.message);
    }
  }finally{
    saving=false;view.recoveryRequest=null;
    render(showSelection?'recovered':'controls-only');
    syncRecoveryCards();
    if(showSelection)$('selection').scrollIntoView({block:'start'});
  }
}
async function stopOperation(id){
  try{
    await api('api/operations/stop',{id});
    $('notice').textContent='已请求安全停止，请等待逐项结果；已完成项保留。';
  }catch(err){error('停止请求未确认，请查看进度后重试：'+err.message);}
  await refreshOperations();
}
async function refreshOperations(){
  clearTimeout(operationTimer);
  const revision=++monitorRevision;
  try{
    const result=await api('api/operations');if(revision!==monitorRevision)return;
    const wasBusy=operating,wasRetrying=monitorFailures>0;monitorFailures=0;
    operating=result.jobs.some(activeOperation)||(result.warnings||[]).length>0;
    handledTrash=new Set(result.handled.trash);handledCopy=new Set(result.handled.copy);
    $('operations-summary').textContent=`展示最近 ${result.jobs.length}/${result.record_count} 个批次；文件标记核对本报告的全部有效操作记录。成功记录不代表文件现在仍在目标位置，操作后请重新扫描。`;
    renderOperationCards(result);
    if(wasRetrying)error();
    if(result.jobs.some(activeOperation)){
      $('notice').textContent=result.jobs.some(job=>activeOperation(job)&&job.stop_requested)?'正在安全停止，请保持本机服务运行，等待当前文件结果。':'文件操作执行中，进度会自动更新。请保持本机服务运行；完成前暂停修改计划。';
      operationTimer=setTimeout(refreshOperations,1000);
    }else if((result.warnings||[]).length){
      $('notice').textContent='部分操作记录无法读取，暂时锁定文件操作。请先核对记录与 文件管理器，再点击“读取操作记录”。';
    }else if(wasBusy&&result.jobs.length){
      if(typeof refreshOrganizedResults==='function')refreshOrganizedResults();
      $('notice').textContent=result.jobs[0].status==='complete'?'操作完成，请重新扫描更新文件清单。':result.jobs[0].status==='cancelled'?'已安全停止，已成功项保留。请查看未处理文件清单，重新选择后预览。':'操作已停止，请查看逐项结果；成功项保留，未确认项先在 文件管理器 核对。';
    }else if(wasRetrying){$('notice').textContent='已恢复连接，没有正在执行的文件操作。';}
    render('activity');
    const submitted=result.jobs.find(job=>job.id===submittedOperationId);
    if(submitted&&!activeOperation(submitted)){
      submittedOperationId='';
      notifyReview('media-operation-finished',{status:submitted.status,mode:submitted.mode});
    }
  }catch(err){
    if(revision!==monitorRevision)return;
    operating=true;monitorFailures++;
    error('进度连接失败，操作状态暂未确认。已锁定执行和计划修改，将自动重连：'+err.message);
    $('notice').textContent='请保持服务运行；也可点击“读取操作记录”重试。';render('activity');
    operationTimer=setTimeout(refreshOperations,Math.min(10000,1000*2**Math.min(monitorFailures,4)));
  }
}
$('refresh-operations').onclick=refreshOperations;
// 切回窗口时，其他窗口可能已处理本次勾选。核对完成前允许取消，但不能提交旧清单。
window.addEventListener('focus',async()=>{
  if(confirmationRefresh||(saving&&!executionChecking))return;
  const refresh=Promise.all([refreshOperations(),refreshBasket()]);
  if(!executionPreview&&!executionChecking)return refresh;
  confirmationRefresh=refresh;
  syncExecutionControls();
  try{await refresh;}
  finally{confirmationRefresh=null;syncExecutionControls();}
});
window.addEventListener('pagehide',()=>{monitorRevision++;clearTimeout(operationTimer);});

// Source-scoped preferences, report-only exceptions and successful-copy browser.
let organizedItems=[],organizedNode='',organizedPage=0,organizedFolderPage=0;
const quickSettings=globalThis.mountQuickSettings($('quick-settings'),{
  busy:()=>saving||operating,
  lock(value){saving=value;render();},
  read:()=>api('api/organize-settings'),
  write:body=>api('api/organize-settings',body),
  choose:()=>api('api/operations/destination',{}),
  preview:values=>previewOperation('copy',false,false,values),
  correctionIds(){
    const paths=quickIssuePanel.selectedPaths();
    const ids=paths.length?paths.map(path=>mediaIds[path]):[...selected];
    if(!ids.length||ids.length>200||ids.some(id=>!id)){
      error('请勾选 1–200 个媒体或问题项，附件需核对其主媒体。');
      return null;
    }
    return ids;
  },
  corrected(){
    executionPreview=null;
    quickIssuePanel.clearSelection('分类修正已保存，问题勾选已清空，请重新预览更新清单。');
  },
});
var quickIssuePanel = globalThis.mountIssueList($('quick-issue-panel'), error);
function updateQuickIssues(preview) {
  quickIssuePanel.replace(preview, data?.items || []);
}
function syncQuickIssueControls() {
  const busy = saving || operating;
  quickIssuePanel?.updateControls(busy, mediaIds);
  quickSettings.refresh();
}
async function openOrganizedCopy(item,action,button,onError=error){
  if(operating||saving||organizedCopyPending(item.id)||!item.can_open)return;
  organizedPendingActions.set(item.id,action);
  button.copyPending=true;button.disabled=true;
  const updateControls=typeof syncBrowseControls==='function'?syncBrowseControls:syncOrganizedCards;
  updateControls();
  try{await api('api/organized-results/action',{id:item.id,action});}
  catch(err){if(button.isConnected!==false||organizedCardsState?.items.some(current=>current.id===item.id))onError(err.message);}
  finally{
    organizedPendingActions.delete(item.id);button.copyPending=false;button.disabled=operating||saving;
    updateControls();
  }
}
const organizedPendingActions=new Map();
let organizedBrowseCache=null;
let organizedRefreshRevision=0,organizedNavigationView,organizedCardsView,organizedCardsState;
function organizedCopyPending(id){return organizedPendingActions.has(id);}
function syncOrganizedCards(){
  if(!organizedCardsState)return;
  if(!organizedCardsView)organizedCardsView=mountOrganizedCopies($('organized-items'),{
    open:openOrganizedCopy,
    preview:item=>{if(!saving&&!operating)viewPictures([item],{copies:true,sequence:organizedCardsState.sequence});},
  });
  organizedCardsView({...organizedCardsState,busy:saving||operating,pending:organizedPendingActions,formatSize:fileSize,
    items:organizedCardsState.items.map(item=>({...item,preview:photoPreviewSource(mediaIds[item.path])}))});
}
async function refreshOrganizedResults(){
  const revision=++organizedRefreshRevision,button=$('organized-refresh');
  button.disabled=true;button.textContent='正在读取…';
  $('organized-message').textContent='正在读取整理结果，可继续浏览已有清单…';
  try{
    const result=await api('api/organized-results');
    if(revision!==organizedRefreshRevision)return;
    organizedItems=result.items;
    $('organized-message').textContent=result.message+' 缩略图沿用扫描预览。';
    renderOrganizedResults();
  }catch(err){
    if(revision===organizedRefreshRevision)$('organized-message').textContent='整理结果暂时无法读取：'+err.message+'。可以重试。';
  }finally{
    if(revision===organizedRefreshRevision){button.disabled=false;button.textContent='刷新整理结果';}
  }
}
function navigateOrganizedResults(key){
  organizedNode=key;organizedPage=organizedFolderPage=0;$('organized-search').value='';renderOrganizedResults();
}
function renderOrganizedResults(){
  const options={key:organizedNode,kind:$('organized-kind').value,query:$('organized-search').value,order:$('organized-sort').value,descendants:$('organized-descendants').checked};
  const signature=JSON.stringify(options);
  if(!organizedBrowseCache||organizedBrowseCache.items!==organizedItems||organizedBrowseCache.signature!==signature){
    const view=organizedResultView(organizedItems,options);
    // Retain only the current view. Paging and thumbnail updates do not change its scope.
    organizedBrowseCache={items:organizedItems,signature:JSON.stringify({...options,key:view.active.key}),view};
  }
  const view=organizedBrowseCache.view;
  const {active:node,folders,rows,ancestors}=view;organizedNode=node.key;
  const folderPages=Math.max(1,Math.ceil(folders.length/30));organizedFolderPage=Math.max(0,Math.min(organizedFolderPage,folderPages-1));
  if(!organizedNavigationView)organizedNavigationView=mountOrganizedNavigation($('organized-breadcrumbs'),$('organized-folders'),navigateOrganizedResults);
  organizedNavigationView({ancestors,currentKey:node.key,
    folders:folders.slice(organizedFolderPage*30,organizedFolderPage*30+30),formatSize:fileSize});
  $('organized-folder-page').textContent=`当前类型的子目录 ${folders.length} 个 · 第 ${organizedFolderPage+1}/${folderPages} 页`;
  $('organized-folder-previous').disabled=organizedFolderPage===0;$('organized-folder-next').disabled=organizedFolderPage>=folderPages-1;
  const pages=Math.max(1,Math.ceil(rows.length/50));organizedPage=Math.max(0,Math.min(organizedPage,pages-1));
  organizedCardsState={items:rows.slice(organizedPage*50,(organizedPage+1)*50),sequence:rows,
    emptyMessage:!organizedItems.length?'还没有成功复制记录，完成整理后点击“刷新整理结果”。':'当前范围没有匹配的副本，可清空搜索、切换类型或勾选包含子文件夹。'};
  syncOrganizedCards();
  const scope=$('organized-search').value.trim()?'搜索当前目录及子目录':!node.key?'全部目录':$('organized-descendants').checked?'当前目录及子目录':'仅当前目录';
  $('organized-summary').textContent=(node.path||'全部整理结果')+` · 目录内共 ${node.count} 项 · ${scope}：${rows.length} 项 · 照片 ${view.photos} · 视频 ${view.videos} · 附件 ${rows.length-view.photos-view.videos} · ${fileSize(view.bytes)}（逻辑大小）`;
  $('organized-page').textContent=`结果第 ${organizedPage+1}/${pages} 页 · 每页最多 50 项`;
  $('organized-up').disabled=!node.key;$('organized-descendants').disabled=!node.key;$('organized-previous').disabled=organizedPage===0;$('organized-next').disabled=organizedPage>=pages-1;
  $('organized-up').onclick=()=>navigateOrganizedResults(node.parent||'');
}
$('organized-refresh').onclick=refreshOrganizedResults;$('organized-root').onclick=()=>navigateOrganizedResults('');
$('organized-search').oninput=$('organized-kind').onchange=$('organized-sort').onchange=$('organized-descendants').onchange=()=>{organizedPage=organizedFolderPage=0;renderOrganizedResults();};
$('organized-reset').onclick=()=>{$('organized-kind').value='';$('organized-sort').value='name';$('organized-descendants').checked=true;navigateOrganizedResults('');};
$('organized-previous').onclick=()=>{organizedPage--;renderOrganizedResults();};$('organized-next').onclick=()=>{organizedPage++;renderOrganizedResults();};
$('organized-folder-previous').onclick=()=>{organizedFolderPage--;renderOrganizedResults();};$('organized-folder-next').onclick=()=>{organizedFolderPage++;renderOrganizedResults();};
// Initialize the organizing workspace once all controls are wired.
syncExecutionControls();
quickSettings.load();
refreshOrganizedResults();
syncQuickIssueControls();
