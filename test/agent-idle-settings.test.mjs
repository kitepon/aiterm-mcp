import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {codexSettingsPreview,codexPreviewMatchesSettings,inspectIdleSettings} from '../dist/harnesses/idle-settings.js';
import {claudeModelPicker,claudeModelPickerRow} from '../dist/harnesses/claude.js';
const expected={model:'gpt-6.1-sol',reasoning_effort:'high',fast:false};
function codexUi(settings=expected){
 let menu=false,query='',selected;const keys=[],commands=[];
 const reset=()=>selected={'model-with-reasoning':true,'current-dir':true,'thread-name':true,'fast-mode':false};reset();
 const screen=()=>{
  if(!menu)return 'OpenAI Codex\n› Ask Codex to do anything\nGPT-6.1-Sol high · /project';
  const model=settings.model+' '+settings.reasoning_effort+(settings.fast?' Fast':'');
  const preview=[selected['model-with-reasoning']?model:null,selected['current-dir']?'/project':null,selected['thread-name']?'thread name':null,selected['fast-mode']?(settings.fast?'Fast':'Standard'):null].filter(Boolean).join(' · ');
  return 'Configure Status Line\nSelect which items to display in the status line.\n\n'+(query||'Type to search')+'\n\n'+Object.entries(selected).filter(([id])=>!query||id.includes(query)).map(([id,on],i)=>(i===0?'› ':'  ')+'['+(on?'x':' ')+'] '+id+'  Current setting').join('\n')+'\n\n'+preview+'\nspace toggle · ←/→ reorder · enter save · esc cancel';
 };
 return {keys,commands,screen,
  async command(text){commands.push(text);assert.equal(text,'/statusline');menu=true;query='';reset();},
  text(text){query+=text;},
  key(...choices){for(const key of choices){keys.push(key);assert.notEqual(key,'Enter','no preview is saved');
   if(key==='BSpace')query=query.slice(0,-1);else if(key==='Space')selected[query]=!selected[query];else if(key==='Escape')menu=false;else throw new Error('unexpected key');}},
  async ready(){return !menu;},
  original(){return selected;},
 };
}
test('Codex native preview reads model, effort and explicit speed, then cancels without a save',async()=>{
 const ui=codexUi();assert.equal(await inspectIdleSettings('codex',expected,ui),true);
 assert.deepEqual(ui.commands,['/statusline']);assert.equal(ui.keys.at(-1),'Escape');assert.equal(await ui.ready(),true);
});
test('Codex native Fast off preview confirms standard speed without saving',async()=>{
 const ui=codexUi(),screen=ui.screen;
 ui.screen=()=>screen().replace(/ · Standard$/m,' · Fast off');
 assert.equal(await inspectIdleSettings('codex',expected,ui),true);
 assert.equal(ui.keys.at(-1),'Escape');assert.equal(await ui.ready(),true);
 assert.equal(codexPreviewMatchesSettings('GPT-6.1-Sol high Fast · Fast off',expected),false);
});
for(const changes of [{model:'different-model'},{reasoning_effort:'low'},{fast:true}])test('Codex native settings mismatch '+JSON.stringify(changes),async()=>{
 const ui=codexUi({...expected,...changes});assert.equal(await inspectIdleSettings('codex',expected,ui),false);
 assert.equal(ui.keys.at(-1),'Escape');assert.equal(await ui.ready(),true);
});
test('Codex current Fast is also read explicitly',async()=>{
 const wanted={...expected,fast:true},ui=codexUi(wanted);assert.equal(await inspectIdleSettings('codex',wanted,ui),true);
});
test('old notices, absent tier, clipped or ambiguous preview and inconsistent values are unknown',()=>{
 for(const preview of ['gpt-6.1-sol high','gpt-6.1-sol high · /project','Service tier set to default','gpt-6.1-sol high · Standard · branch','gpt-6.1-sol high Fast · Standard','gpt-6.1-sol high · Fast','gpt-6.1-sol hi… · Standard'])assert.equal(codexPreviewMatchesSettings(preview,expected),false,preview);
 assert.equal(codexSettingsPreview('Configure Status Line\n› [x] fast-mode  Speed\nStandard'),null);
});
function claudeUi({effort='high',model='Sonnet 5',cursor=true,fastUnknown=false}={}){
 let view='idle';const keys=[],commands=[];
 return {keys,commands,
  screen(){if(view==='idle')return 'Claude Code\n❯';if(view==='model')return 'Select model\n'+(cursor?'❯ ':'  ')+'1. '+model+' ✔\n● '+effort+' effort\nEnter to set as default · s to use this session only · Esc to cancel';return '↯ Fast mode\n'+(fastUnknown?'Unavailable layout changed':'Fast mode requires usage credits · /usage-credits to turn them on')+'\nEsc to cancel';},
  async command(text){commands.push(text);assert(['/model','/fast'].includes(text));view=text.slice(1);},
  text(){throw new Error('no text input inside Claude menus');},
  key(key){keys.push(key);assert.equal(key,'Escape');view='idle';},
  async ready(){return view==='idle';},
 };
}
const claude={model:'claude-sonnet-5',reasoning_effort:'high',fast:false};
test('Claude reads the current checked model and effort and explicit unavailable fast state',async()=>{
 const ui=claudeUi();assert.equal(await inspectIdleSettings('claude',claude,ui),true);
 assert.deepEqual(ui.commands,['/model','/fast']);assert.deepEqual(ui.keys,['Escape','Escape']);
});
for(const options of [{model:'Opus 5.5'},{effort:'low'},{cursor:false},{fastUnknown:true}])test('Claude refuses mismatched or unconfirmed native menus '+JSON.stringify(options),async()=>{
 const ui=claudeUi(options);assert.equal(await inspectIdleSettings('claude',claude,ui),false);assert.equal(await ui.ready(),true);
});
// Captured from Claude Code 2.1.354 on Linux (80 and 160 columns): lower-case footers, wrapped descriptions.
const picker354 = {
 80: [
 "  Select model",
 "  Your pick is the default for new sessions. For other models, use --model.",
 "",
 "    1. Default (recommended)  Use the default model (currently Opus 5.6) ·",
 "                              $4/$20 per Mtok",
 "    2. Opus                   Opus 5.6 · For complex work and everyday tasks ·",
 "                              $4/$20 per Mtok",
 "    3. Fable                  Fable 5.2 · For your toughest challenges ·",
 "                              $8/$40 per Mtok",
 "  ❯ 4. Sonnet ✔               Sonnet 5.6 · Most efficient for simpler tasks ·",
 "                              $2/$10 per Mtok",
 "    5. Haiku                  Haiku 5.5 · Fastest for quick answers ·",
 "                              $0.10/$0.50 per Mtok ($0.50/$2.50 for prompts",
 "                              over 100k)",
 "",
 "  ○ Low effort ←/→ to adjust",
 "",
 "  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel"
].join('\n'),
 160: [
 "  Select model",
 "  Your pick is the default for new sessions. For other models, use --model.",
 "",
 "    1. Default (recommended)  Use the default model (currently Opus 5.6) · $4/$20 per Mtok",
 "    2. Opus                   Opus 5.6 · For complex work and everyday tasks · $4/$20 per Mtok",
 "    3. Fable                  Fable 5.2 · For your toughest challenges · $8/$40 per Mtok",
 "  ❯ 4. Sonnet ✔               Sonnet 5.6 · Most efficient for simpler tasks · $2/$10 per Mtok",
 "    5. Haiku                  Haiku 5.5 · Fastest for quick answers · $0.10/$0.50 per Mtok ($0.50/$2.50 for prompts over 100k)",
 "",
 "  ○ Low effort ←/→ to adjust",
 "",
 "  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel"
].join('\n'),
};
const fast354 = [
 "  ↯ Fast mode",
 "  High-speed mode for Opus 5.5. Draws from usage credits at a higher rate.",
 "  Separate rate limits apply.",
 "",
 "  ℹ Fast mode has been disabled by your organization",
 "",
 "  Learn more: https://code.claude.com/docs/en/fast-mode",
 "",
 "  esc to cancel"
].join('\n');
function menuUi(menus){
 let view=null;const keys=[];
 return {keys,
  screen(){return view===null?'Claude Code\n────────\n❯ \n────────\n  ⏵⏵ auto mode on (shift+tab to cycle)':menus[view];},
  async command(text){view=text;},
  text(){throw new Error('no text input inside Claude menus');},
  key(key){keys.push(key);assert.equal(key,'Escape');view=null;},
  async ready(){return view===null;},
 };
}
for(const width of [80,160])test('Claude 2.1.354 menus at '+width+' columns are read and closed',async()=>{
 const menu=claudeModelPicker(picker354[width]);
 assert.equal(menu.effort,'low');assert.equal(menu.session_only,true);assert.equal(menu.rows.length,5);
 assert.equal(claudeModelPickerRow(menu.rows,'claude-sonnet-5-6'),menu.rows.find(row=>row.current&&row.cursor));
 const ui=menuUi({'/model':picker354[width],'/fast':fast354});
 // The model and effort match, so /fast opens too; its "disabled by your organization" body stays unconfirmed.
 assert.equal(await inspectIdleSettings('claude',{model:'claude-sonnet-5-6',reasoning_effort:'low',fast:false},ui),false);
 assert.deepEqual(ui.keys,['Escape','Escape']);assert.equal(await ui.ready(),true);
});
test('a menu in a layout the check cannot read is closed with one Escape',async()=>{
 const ui=menuUi({'/model':'  Some new picker\n\n  press q to leave'});
 assert.equal(await inspectIdleSettings('claude',claude,ui),false);
 assert.deepEqual(ui.keys,['Escape']);assert.equal(await ui.ready(),true);
});

test('unconfirmed recipe or harness does not open any native menu',async()=>{
 const ui=codexUi();assert.equal(await inspectIdleSettings('codex',{...expected,model:null},ui),false);
 assert.equal(await inspectIdleSettings('grok',expected,ui),false);assert.deepEqual(ui.commands,[]);
});

test('an old settings menu above the current composer is not an active menu',async()=>{
 const ui=codexUi();await ui.command('/statusline');
 assert.equal(codexSettingsPreview(ui.screen()+'\n› Ask Codex to do anything'),null);
});

test('Claude aliases and dated models without an exact native identity open no menus',async()=>{
 for(const model of ['default','sonnet','claude-sonnet-5-20261001']){
  const ui=claudeUi();assert.equal(await inspectIdleSettings('claude',{...claude,model},ui),false);assert.deepEqual(ui.commands,[]);assert.deepEqual(ui.keys,[]);
 }
});
