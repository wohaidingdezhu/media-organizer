// Saved scan statistics and manual candidates; neither action executes cleanup.
let basketIds=new Set(),basketReady=false,basketLoading=false,basketError='',basketLimit=200,basketAction='',basketView;
function updateBasketControls(chosen){
  if(!data)return;
  if(!chosen)chosen=managementItemsFor(data.items,selected);
  let trashed=0,bytes=0,selectable=false;
  for(const item of managementItemsFor(data.items,basketIds)){
    bytes+=item.bytes;
    if(handledTrash.has(item.path))trashed++;
    else if(mediaIds[item.path]===item.id)selectable=true;
  }
  const busy=saving||operating||basketLoading;
  const additions=chosen.filter(item=>!basketIds.has(item.id)&&!handledTrash.has(item.path)).length;
  const excess=basketIds.size+additions-basketLimit;
  const capacity=excess>0?`加入所选将超出 ${excess} 项，请减少勾选或先移出部分候选。`:'';
  if(!basketView)basketView=mountBasketControls($('basket-controls'),{
    add:()=>mutateBasket('add',managementItemsFor(data.items,selected).filter(item=>!basketIds.has(item.id)&&!handledTrash.has(item.path)).map(item=>item.id)),
    remove:()=>mutateBasket('remove',[...selected].filter(id=>basketIds.has(id))),
    clear:()=>mutateBasket('clear',[]),view:()=>showBasket(false),select:()=>showBasket(true),refresh:refreshBasket,
  });
  basketView({error:basketError,loading:basketLoading,action:basketAction,
    summary:basketError||(!basketReady?'正在读取候选篮…':`${basketIds.size}/${basketLimit} 个候选 · ${fileSize(bytes)} 逻辑大小${trashed?' · '+trashed+' 项已有清理成功记录，可逐项移出':''}。${capacity||'候选记录仅属于本次扫描。'}`),
    canAdd:basketReady&&!busy&&additions>0&&excess<=0,
    canView:basketReady&&!saving&&!basketLoading,
    canSelect:basketReady&&!busy&&selectable,
    canRemove:basketReady&&!busy&&chosen.some(item=>basketIds.has(item.id)),
    canClear:basketReady&&!busy&&basketIds.size>0,canRefresh:!saving&&!basketLoading,
  });
}
function acceptBasket(result){basketIds=new Set(result.ids);if(browse.risk==='basket')for(const id of selected)if(!basketIds.has(id))selected.delete(id);basketLimit=result.limit;basketReady=true;basketError='';}
async function refreshBasket(){
  if(basketLoading||(saving&&basketReady))return;
  basketLoading=true;updateBasketControls();renderStorage();
  try{acceptBasket(await api('api/basket'));}
  catch(err){basketReady=false;basketError='候选篮读取失败，候选记录已保留：'+err.message;}
  finally{basketLoading=false;render('activity');}
}
async function mutateBasket(action,ids){
  if(saving||operating||basketLoading||!basketReady)return;
  saving=true;basketAction=action;basketError='';error();render('controls-only');
  try{
    acceptBasket(await api('api/basket',{action,ids}));
    $('notice').textContent=action==='add'?'候选已保存，可继续搜索其他文件；原媒体未变化。':action==='remove'?'已移出候选篮；原媒体未变化。':'候选篮已清空；原媒体未变化。';
  }catch(err){basketError=err.message;error('候选篮未更新：'+err.message);}
  finally{saving=false;basketAction='';render('activity');}
}
function resetListFilters(){wallUsers.reset();folderBrowser.reset();for(const id of filters)browse[id]='';browse['view-mode']='list';page=0;selected.clear();}
function showBasket(selectAll){
  if(saving||basketLoading||!basketReady||!data||(selectAll&&operating))return;
  resetListFilters();browse.risk='basket';
  if(selectAll){
    const candidates=managementItemsFor(data.items,basketIds,{reportOrder:true});
    selected=new Set(candidates.filter(item=>!handledTrash.has(item.path)&&mediaIds[item.path]===item.id).map(item=>item.id));
    $('notice').textContent=`已勾选候选篮中 ${selected.size} 个可预览文件，仍须核对并重新预览确认；跳过已清理或缺少操作信息的项。`;
  }
  render();$('selection').scrollIntoView({block:'start'});
}

function storageFilter(field,value){
  if(saving||!data)return;
  resetListFilters();browse.sort='size';
  if(field==='folder'){
    browse['source-folder']=value;
  }else if(field==='kind')browse.kind=value;
  else if(field==='path')browse.search=value;
  else if(field==='month'){
    browse.kind='照片';
    browse['photo-month']=value;
  }
  $('storage-panel').open=false;render();$('selection').scrollIntoView({block:'start'});
}
const renderStoragePanel = mountStoragePanel($('storage-section'), {
  load: () => api('api/storage'),
  formatSize: fileSize,
  filter: storageFilter,
  add: id => mutateBasket('add', [id]),
});
function renderStorage() {
  renderStoragePanel({
    saving: saving || !data,
    canAdd: basketReady && basketIds.size < basketLimit && !basketLoading && !saving && !operating,
    basket: basketIds,
    handled: handledTrash,
  });
}
renderStorage();
