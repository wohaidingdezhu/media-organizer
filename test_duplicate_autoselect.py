"""Generated duplicate groups exercise selection limits without media I/O."""
from pathlib import Path
import shutil
import subprocess
import unittest


class DuplicateAutoSelectionTests(unittest.TestCase):
    def test_similar_selection_bounds_unique_candidates_and_preserves_inversion(self):
        node = shutil.which('node')
        self.assertIsNotNone(node, 'Both platform CI jobs install Node for UI tests')
        code = r'''
const assert=require('assert/strict'),fs=require('fs'),vm=require('vm');
const source=fs.readFileSync(process.argv[1],'utf8');
const functions=source.slice(source.indexOf('function reviewVisibleIds('),source.indexOf('function reviewPick('));
const groups=Array.from({length:2000},(_,i)=>({files:[{id:'shared',kind:'photo'},{id:'photo-'+i,kind:'photo'}]}));
function verify(rows,invalid=new Set(),bounded=false){
  let checks=0;
  const scope={reviewMode:'similar',reviewSelected:new Set(),reviewSelectable:()=>true,syncAvailability(){},
    canTrash:ids=>{checks++;return !invalid.has(ids[0]);}};
  vm.createContext(scope);vm.runInContext(functions,scope);
  const expected=[...new Set(rows.flatMap(group=>group.files.filter(file=>!invalid.has(file.id)).map(file=>file.id)))];
  scope.reviewChoose(rows);
  assert.deepEqual(Array.from(scope.reviewSelected),expected.slice(0,200));
  assert.equal(scope.reviewFeedback.includes('已选前 200'),expected.length>200);
  if(bounded)assert(checks<600,'similar selection scanned the complete candidate list: '+checks);
  const chosen=new Set(scope.reviewSelected);
  scope.reviewInvert(rows);
  assert.deepEqual(Array.from(scope.reviewSelected),expected.filter(id=>!chosen.has(id)).slice(0,200));
  // Exact inversion still retains at least one member from each complete group.
  scope.reviewMode='exact';scope.reviewSelected=new Set();scope.reviewInvert(rows);
  const inverted=new Set(expected);
  for(const group of rows)if(group.files.every(file=>inverted.has(file.id)))inverted.delete(group.files.at(-1).id);
  assert.deepEqual(Array.from(scope.reviewSelected),[...inverted].slice(0,200));
}
const before=JSON.stringify(groups);
verify(groups,new Set(['photo-0']),true);
verify(groups.slice(0,199));verify(groups.slice(0,200));verify([]);
verify(groups.slice(0,20),new Set(['shared',...Array.from({length:20},(_,i)=>'photo-'+i)]));
assert.equal(JSON.stringify(groups),before);
'''
        result = subprocess.run([node, '-e', code, str(Path(__file__).with_name('media_center.js'))],
                                capture_output=True, text=True, encoding='utf-8', timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_large_mixed_groups_stop_after_limit_without_changing_selection_rules(self):
        node = shutil.which('node')
        self.assertIsNotNone(node, 'Both platform CI jobs install Node for UI tests')
        code = r'''
const assert=require('assert/strict'),fs=require('fs'),vm=require('vm');
const source=fs.readFileSync(process.argv[1],'utf8');
const functionSource=source.slice(source.indexOf('function reviewSelectCopies('),source.indexOf('function reviewVisibleIds('));
function verify(groups,favorites=new Set(),invalid=new Set(),bounded=false){
  let checks=0;
  const scope={byId:new Map([...favorites].map(id=>[id,{favorite:true}]))};
  scope.canTrash=ids=>{checks++;return !invalid.has(ids[0]);};
  vm.createContext(scope);vm.runInContext(functionSource,scope);
  const expected=[];
  for(const group of groups){
    if(group.files.length<2||group.files.some(file=>invalid.has(file.id)))continue;
    const kept=group.files.filter(file=>favorites.has(file.owner));
    const ids=new Set((kept.length?kept:group.files.slice(-1)).map(file=>file.id));
    expected.push(...group.files.filter(file=>!ids.has(file.id)).map(file=>file.id));
  }
  scope.reviewSelectCopies(groups);
  assert.deepEqual(Array.from(scope.reviewSelected),expected.slice(0,200));
  assert.equal(scope.reviewFeedback.includes('已选前 200'),expected.length>200);
  for(const group of groups)assert(!group.files.length||group.files.some(file=>!scope.reviewSelected.has(file.id)));
  for(const group of groups)for(const file of group.files)if(favorites.has(file.owner))assert(!scope.reviewSelected.has(file.id));
  if(bounded)assert(checks<600,'auto-selection continued scanning groups after the first omitted candidate: '+checks);
}
const groups=Array.from({length:2000},(_,i)=>({files:[0,1].map(j=>({id:i+'-'+j,owner:i+'-'+j,kind:i%2?'video':'photo'}))}));
const favorites=new Set(groups.filter((_,i)=>i%7===0).flatMap(group=>group.files.map(file=>file.owner)));
const before=JSON.stringify(groups);
verify(groups,favorites,new Set(['1-0']),true);
verify([]);
verify(groups.slice(0,200));
verify([...groups.slice(0,200),...groups.slice(200).map(group=>({files:group.files.slice(0,1)}))]);
verify(groups.slice(0,20),new Set(groups.flatMap(group=>group.files.map(file=>file.owner))));
for(const length of [201,202])verify([{files:Array.from({length},(_,i)=>({id:'large-'+i,owner:'large-'+i}))}]);
assert.equal(JSON.stringify(groups),before);
'''
        result = subprocess.run([node, '-e', code, str(Path(__file__).with_name('media_center.js'))],
                                capture_output=True, text=True, encoding='utf-8', timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
