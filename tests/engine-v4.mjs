// Engine v4 "ideas first": Claude plans searches, the site searches Amazon, Claude picks only real listings.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import {database} from './d1-fixture.mjs';
import {recommendV4} from '../server/engine-v4.mjs';

const concepts=JSON.parse(fs.readFileSync('library/concepts.json','utf8')).filter(c=>c.status==='approved');
const profile={relation:'friend',occasion:'birthday',ageRange:'adult',recipientPreference:'men',interests:['sportFitness'],subinterests:['fitness'],interestLevel:'start',tone:'useful',budget:40,minBudget:0,avoid:[]};
const item=(asin,title,price)=>({asin,detailPageURL:`https://www.amazon.it/dp/${asin}?tag=3gifts-21`,itemInfo:{title:{displayValue:title}},offersV2:{listings:[{isBuyBoxWinner:true,price:{money:{amount:price,currency:'EUR'}},availability:{type:'IN_STOCK'}}]}});
const env=(db,client)=>({DB:db,ANTHROPIC_CLIENT:client,AMAZON_CREATORS_CLIENT_ID:'v4-'+Math.random(),AMAZON_CREATORS_CLIENT_SECRET:'s',AMAZON_CREATORS_VERSION:'3.2',AMAZON_PARTNER_TAG:'3gifts-21'});
const request=body=>new Request('https://3gifts.it/api/v4/recommend',{method:'POST',headers:{Origin:'https://3gifts.it','Content-Type':'application/json'},body:JSON.stringify(body)});
const searches=[];
function amazon(){globalThis.fetch=async(url,init)=>{
  if(String(url).includes('/auth/o2/token'))return new Response(JSON.stringify({access_token:'t',expires_in:3600}),{status:200});
  const body=JSON.parse(init.body);searches.push(body.keywords);
  const results={'fascia braccio porta telefono corsa':[item('B0000RUN01','Fascia da braccio porta telefono per corsa',19),item('B0000KID01','Fascia porta telefono per bambini',12)],
    'calze tecniche running':[item('B0000SOX01','Calze tecniche running antivescica uomo',16),item('B0000SOX02','Calze running donna',15)]}[body.keywords]||[];
  return new Response(JSON.stringify({searchResult:{items:results}}),{status:200});
};}
function claude(calls,{plan,pick,fail}){return {beta:{messages:{create:async p=>{calls.push(p);const planning=p.system[0].text.includes('Proponi da 3');
  if(fail&&planning)throw Error('timeout');
  return {stop_reason:'end_turn',usage:{},content:[{type:'text',text:JSON.stringify(planning?plan:pick)}]};}}}};}

test('ideas become searches, Claude picks only real listings, kids and wrong-gender items never reach it', async () => {
  amazon();const {binding}=database();const calls=[];
  const plan={idee:[{posizione:'sicura',archetipo:'kit d\'inizio',idea:'Fascia porta telefono per correre',ricerca:'fascia braccio porta telefono corsa'},{posizione:'colpisce',archetipo:'strumento chiave',idea:'Calze tecniche',ricerca:'calze tecniche running'}]};
  const pick={scelte:[{id:'I1P1',posizione:'sicura',perche:'Ha appena iniziato a correre: tiene il telefono fermo.',biglietto:'Per i tuoi primi chilometri.'},{id:'I9P9',posizione:'colpisce',perche:'inventato',biglietto:'x'},{id:'I2P1',posizione:'colpisce',perche:'Niente vesciche nelle prime uscite.',biglietto:'Corri leggero.'}],domanda:''};
  const res=await recommendV4(request({profile,note:'ha appena iniziato a correre',rejectedAsins:[]}),env(binding,claude(calls,{plan,pick})),concepts,{now:Date.now()});
  const body=await res.json();
  assert.equal(body.engine,'ai-v4');assert.equal(body.method,'research-20261007');
  assert.deepEqual(body.products.map(p=>p.asin),['B0000RUN01','B0000SOX01'],'an invented id is ignored');
  assert.equal(body.products[0].slotLabel,'La scelta sicura');assert.equal(body.products[0].cardMessage,'Per i tuoi primi chilometri.');
  assert.match(body.products[0].directUrl,/tag=3gifts-21/);
  assert.deepEqual(searches.slice(-2),['fascia braccio porta telefono corsa','calze tecniche running']);
  const pickPrompt=calls[1].messages[0].content;
  assert.match(pickPrompt,/Fascia da braccio porta telefono per corsa/);
  assert.doesNotMatch(pickPrompt,/per bambini/,'children\'s listing filtered before Claude sees it');
  assert.doesNotMatch(pickPrompt,/Calze running donna/,'women\'s listing filtered for a man');
  assert.match(calls[0].messages[0].content,/<nota>ha appena iniziato a correre<\/nota>/);
  assert.match(calls[0].messages[0].content,/Con queste passioni: vuole iniziare/);
});

test('if planning fails the v1 answer is served, without the note', async () => {
  amazon();const {binding}=database();const v1Bodies=[];
  const runV1=async r=>{v1Bodies.push(await r.json());return Response.json({method:'research-20261007',products:[{asin:'B0000000V1',title:'Prodotto v1',price:20}]});};
  const res=await recommendV4(request({profile:{...profile,relation:'acquaintance'},note:'segreto',rejectedAsins:[]}),env(binding,claude([],{fail:true})),concepts,{runV1,now:Date.now()});
  const body=await res.json();
  assert.equal(body.engine,'v1-fallback');assert.equal(body.products[0].asin,'B0000000V1');
  assert.ok(!('note' in v1Bodies[0]));assert.equal(v1Bodies[0].profile.relation,'colleague');
});

test('a faster planning model is used only on the evaluation channel; picking stays on Opus', async () => {
  const plan={idee:[{posizione:'sicura',archetipo:'kit d\'inizio',idea:'Fascia',ricerca:'fascia braccio porta telefono corsa'}]};
  const pick={scelte:[{id:'I1P1',posizione:'sicura',perche:'ok',biglietto:'ok'}],domanda:''};
  const run=async headers=>{amazon();const {binding}=database();const calls=[];
    const req=new Request('https://3gifts.it/api/v4/recommend',{method:'POST',headers:{Origin:'https://3gifts.it','Content-Type':'application/json',...headers},body:JSON.stringify({profile,planModel:'claude-haiku-5-5',rejectedAsins:[]})});
    const body=await (await recommendV4(req,{...env(binding,claude(calls,{plan,pick})),EVAL_TOKEN:'segreto'},concepts,{now:Date.now()})).json();
    return {calls,body};};
  const visitor=await run({});
  assert.equal(visitor.calls[0].model,'claude-opus-5-5');assert.ok(!('planModel' in visitor.body.timing));
  const wrong=await run({'X-Eval-Token':'no'});assert.equal(wrong.calls[0].model,'claude-opus-5-5');
  const evaluation=await run({'X-Eval-Token':'segreto'});
  assert.equal(evaluation.calls[0].model,'claude-haiku-5-5');assert.ok(!('fallbacks' in evaluation.calls[0]),'Haiku has no server-side fallback');
  assert.equal(evaluation.calls[1].model,'claude-opus-5-5');assert.equal(evaluation.body.timing.planModel,'claude-haiku-5-5');
});

test('a note about a cat keeps dog products out, and the other way round', async () => {
  const {speciesAllowed}=await import('../server/engine-v4.mjs');
  const cat=speciesAllowed('ha un gatto che adora');
  assert.equal(cat('Tappetino da leccare per cani'),false);assert.equal(cat('Fontanella per gatti'),true);assert.equal(cat('Gioco per cani e gatti'),true);assert.equal(cat('Tazza in ceramica'),true);
  assert.equal(speciesAllowed('ha un cane')('Tiragraffi per gatti'),false);
  assert.equal(speciesAllowed('')('Tiragraffi per gatti'),true,'no note, no filter');
});

test('when Amazon refuses the account, the ideas still arrive as budget-filtered Amazon searches', async () => {
  globalThis.fetch=async(url)=>String(url).includes('/auth/o2/token')?new Response(JSON.stringify({access_token:'t',expires_in:3600}),{status:200}):new Response(JSON.stringify({message:'Your account does not currently meet the eligibility requirements'}),{status:403});
  const {binding}=database();const calls=[];
  const plan={idee:[{posizione:'sicura',archetipo:'kit d\'inizio',idea:'Fascia porta telefono per correre',ricerca:'fascia braccio porta telefono corsa'},{posizione:'colpisce',archetipo:'strumento chiave',idea:'Calze tecniche',ricerca:'calze tecniche running'}]};
  const client={beta:{messages:{create:async p=>{calls.push(p);const planning=p.system[0].text.includes('Proponi da 3');
    return {stop_reason:'end_turn',usage:{},content:[{type:'text',text:JSON.stringify(planning?plan:{scelte:[{idea:2,titolo:'Calze tecniche da corsa',perche:'Niente vesciche.',biglietto:'Corri leggero.'},{idea:9,titolo:'x',perche:'x',biglietto:'x'},{idea:1,titolo:'Fascia porta telefono',perche:'Telefono fermo.',biglietto:'Primi chilometri.'}]})}]};}}}};
  const body=await (await recommendV4(request({profile:{...profile,budget:40,minBudget:10},rejectedAsins:[]}),env(binding,client),concepts,{now:Date.now()})).json();
  assert.equal(body.engine,'ai-v4-offline');assert.equal(body.offline,true);assert.equal(body.method,'research-20261007');
  assert.deepEqual(body.products.map(p=>p.title),['Calze tecniche da corsa','Fascia porta telefono'],'an invented idea number is ignored');
  const url=new URL(body.products[0].url);
  assert.equal(url.hostname,'www.amazon.it');assert.equal(url.pathname,'/s');assert.equal(url.searchParams.get('k'),'calze tecniche running');
  assert.equal(url.searchParams.get('rh'),'p_36:1000-4000');assert.equal(url.searchParams.get('tag'),'3gifts-21');
  assert.equal(body.products[0].type,'amazonSearch');assert.equal(body.products[0].price,null);assert.equal(body.products[0].slotLabel,'Quella che colpisce');
  assert.equal(calls.length,2,'one plan and one offline choice');assert.match(calls[1].system[0].text,/Oggi non vediamo i prodotti/);
});

test('with Claude and Amazon both down, three library ideas with budget-filtered Amazon searches', async () => {
  globalThis.fetch=async url=>String(url).includes('/auth/o2/token')?new Response(JSON.stringify({access_token:'t',expires_in:3600}),{status:200}):new Response(JSON.stringify({errors:[{code:'AssociateNotEligible',message:'Your account does not currently meet the eligibility requirements'}]}),{status:403});
  const {binding}=database();
  const down={beta:{messages:{create:async()=>{throw Error('credit balance too low');}}}};
  const runV1=async()=>new Response(JSON.stringify({products:[],code:'AmazonTemporarilyUnavailable'}),{status:503});
  const women={...profile,recipientPreference:'women',interests:['culture'],subinterests:['books'],budget:40,minBudget:15,occasion:'christmas'};
  const res=await recommendV4(request({profile:women,note:''}),env(binding,down),concepts,{now:Date.now(),runV1});
  const body=await res.json();
  assert.equal(body.engine,'library-offline');assert.equal(body.offline,true);
  assert.equal(body.products.length,3);
  assert.equal(new Set(body.products.map(p=>p.conceptId)).size,3,'three different ideas');
  for(const p of body.products){
    assert.equal(p.type,'amazonSearch');assert.equal(p.price,null);
    assert.match(p.url,/^https:\/\/www\.amazon\.it\/s\?/);assert.match(p.url,/tag=3gifts-21/);assert.match(p.url,/p_36%3A1500-4000/);
    const c=concepts.find(x=>x.id===p.conceptId);
    assert.ok(c.price.min<=40&&c.price.max>=15,'idea fits the budget');
    assert.ok(c.gender!=='men','no men-only idea for a woman');
    assert.ok(p.why.length>0);
  }
  assert.ok(body.products.some(p=>concepts.find(x=>x.id===p.conceptId).interests.includes('culture')),'the chosen interest is covered');
});
