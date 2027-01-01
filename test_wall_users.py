"""Actual shared photo/movie username controls, using report-only fixtures."""
from pathlib import Path
import shutil
import subprocess
import unittest


class WallUserTests(unittest.TestCase):
    def test_shared_toolbar_assignment_filter_refresh_and_failure_guards(self):
        code = r"""
const assert=require('assert'),{createWallUsers}=require(process.argv[1]);
class E{constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.value='';this.disabled=false;this.textContent='';}append(...children){this.children.push(...children);}replaceChildren(...children){this.children=children;}get options(){return this.children;}setAttribute(){}}
const {loadView,mountTestView}=require(require('path').join(require('path').dirname(process.argv[1]),'frontend/view-test-dom.cjs'));
const {WallUserControls}=loadView('wall-user-controls.jsx');
global.wallUserPlan=loadView('user-plan.ts');
global.mountWallUserControls=(host,actions)=>mountTestView(host,tag=>new E(tag),state=>WallUserControls({state,actions})).render;
const photo = {id:'photo:p',title:'照片',username:'张三',user_id:'u',files:[{id:'p',path:'C:\\照片\\p.png'}]};
const movie = {id:'movie:m',title:'电影',username:'归属不一致',user_id:'mixed',
  files:['CD1','CD2','4K'].map(id=>({id,path:'/电影/'+id+'.mp4'}))};
let snapshot={revision:'r',users:[{id:'u',name:'张三'}],items:[photo,movie]};
let calls=[],fail=false,locked=false,changes=0;
global.fetch=async(route,options)=>{
  assert.equal(route,'api/users');
  if(fail)return {ok:false,json:async()=>({error:'用户名已变化'})};
  if(options?.body){
    const body=JSON.parse(options.body);
    calls.push(body);
    assert.equal(body.revision,snapshot.revision);
    snapshot={...snapshot,revision:'r'+calls.length,items:snapshot.items.map(item=>
      body.ids.includes(item.id)?{...item,user_id:body.user_id,username:body.user_id?'张三':'未分配'}:item)};
  }
  return {ok:true,json:async()=>snapshot};
};
(async()=>{
  const host=new E('div'),wall=createWallUsers({host,changed:()=>changes++,locked:()=>locked});
  const [filter,assign,save,refresh,message,clear]=host.children;
  assert.ok(save.disabled);
  await wall.load();
  assert.equal(wall.label(['/电影/4K.mp4']),'归属不一致');
  assert.ok(changes);
  filter.value='mixed';filter.onchange();
  assert.ok(wall.matches(movie.files.map(f=>f.path)));
  assert(!wall.matches([photo.files[0].path]));
  wall.toggle(['/电影/CD1.mp4'],true);
  assert.ok(wall.checked(['/电影/4K.mp4']));
  assert.match(save.textContent,/1 项，含 3 个文件/);
  assert.ok(save.disabled);
  await save.onclick();
  assert.equal(calls.length,0,'blank owner must not clear a whole movie');
  assign.value='u';assign.onchange();
  await save.onclick();
  assert.deepEqual(calls[0].ids,['movie:m']);
  assert.equal(wall.label(['/电影/CD2.mp4']),'张三');
  assert(!wall.matches(['/电影/CD1.mp4']));
  filter.value='u';filter.onchange();
  assert.ok(wall.matches(['/电影/4K.mp4']));
  wall.reset();
  assert.equal(filter.value,'');
  assert.ok(wall.matches(['/电影/4K.mp4']));
  locked=true;wall.update();
  assert.ok(save.disabled);
  assert(!wall.selectable(['/电影/CD1.mp4']));
  locked=false;wall.update();
  fail=true;
  await save.onclick();
  assert.match(message.textContent,/未确认.*刷新/);
  assert.ok(save.disabled);
  assert.equal(calls.length,1);
  await refresh.onclick();
  assert.equal(wall.label(['/电影/CD1.mp4']),'张三');
  assert.ok(save.disabled);
  assert.ok(wall.checked(['/电影/CD1.mp4']));
  fail=false;
  await refresh.onclick();
  assert.ok(wall.checked(['/电影/CD1.mp4']));
  assert(!save.disabled);

  // 保留作品标识但调换分段时，旧勾选不能套用到新的文件集合。
  const other={...movie,id:'movie:other',files:[{id:'extra',path:'/电影/extra.mp4'}]};
  snapshot={...snapshot,revision:'added',items:[...snapshot.items,other]};
  await refresh.onclick();
  wall.toggle(['/电影/extra.mp4'],true);
  const moved={...movie,files:[movie.files[0],movie.files[2]]};
  snapshot={...snapshot,revision:'split',items:[photo,moved,other,{...movie,id:'movie:split',files:[movie.files[1]]}]};
  await refresh.onclick();
  assert(!wall.checked(['/电影/CD1.mp4']));
  assert(wall.checked(['/电影/extra.mp4']));
  assert.match(message.textContent,/1 部影片的分组已变化/);
  assert(!wall.selectable(['/电影/CD1.mp4','/电影/CD2.mp4']));
  assert(save.disabled && assign.value==='');
  clear.onclick();
  assert(!wall.checked(['/电影/extra.mp4']));

  let selected=[photo.files[0].path];
  const photoHost=new E('div'),photoWall=createWallUsers({host:photoHost,selectedPaths:()=>selected,changed:()=>{}});
  await photoWall.load();
  const [pf,pa,ps]=photoHost.children;
  assert(ps.disabled);
  pa.value='unassigned';pa.onchange();
  await ps.onclick();
  assert.deepEqual(calls[1].ids,['photo:p']);
  assert.equal(calls[1].user_id,'');
  assert.equal(photoWall.label(selected),'未分配');
  assert(ps.disabled && pa.value==='');
  pf.value='unassigned';pf.onchange();
  assert(photoWall.matches(selected));
  pa.value='u';pa.onchange();
  selected.push('/missing.png');photoWall.update();
  assert(ps.disabled);
  assert(!photoWall.selectable(selected));
  await ps.onclick();
  assert.equal(calls.length,2);
  snapshot={revision:'many',users:snapshot.users,items:Array.from({length:201},(_,i)=>({
    id:'photo:'+i,title:'样例',user_id:'',username:'未分配',files:[{id:String(i),path:'/generated/'+i+'.png'}]}))};
  selected=snapshot.items.map(item=>item.files[0].path);
  await photoWall.load();
  assert.ok(ps.disabled);
  assert(ps.textContent.includes('201'));
  pa.value='u';pa.onchange();
  assert.ok(ps.disabled);
  selected.pop();photoWall.update();
  assert(!ps.disabled);
  const first=snapshot.items[0];
  snapshot={...snapshot,revision:'regrouped',items:[{...first,files:[...first.files,{id:'part',path:'/generated/part.mp4'}]},...snapshot.items.slice(1)]};
  await photoWall.load();
  assert(ps.disabled && pa.value==='');
  assert.match(ps.textContent,/200 项，含 201 个文件/);
  assert.equal(selected.length,200);
})().catch(error=>{console.error(error);process.exitCode=1;});
"""
        executable = shutil.which('node')
        self.assertIsNotNone(executable, 'Both-platform CI installs Node for shared interface behavior tests')
        result = subprocess.run([executable, '-e', code, str(Path(__file__).with_name('wall_users.js'))],
                                capture_output=True, text=True, encoding='utf-8', timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
