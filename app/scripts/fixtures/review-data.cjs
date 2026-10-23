const date='2026-09-25T10:00:00Z';
const user={id:1,name:'Ahmed Umar',email:'ahmed@example.test',email_verified_at:date,default_currency_code:'MVR',avatar_url:null,has_password:true,connected_providers:[],created_at:date};
const names=['Ahmed Umar','Aishath Mariyam Mohamed','Mohamed Zayaan','Fathimath Nasha'];
const groups=['Bali with the whole crew','Hulhumalé apartment & groceries','Friday coffee club'].map((name,i)=>({id:i+1,name,reporting_currency_code:i===1?'USD':'MVR',has_photo:false,photo_url:null,created_by:1,active_member_count:4,is_archived:false,archived_at:null,members:names.map((name,j)=>({id:j+1,group_id:i+1,role:j===0?'owner':'member',user:{id:j+1,name},joined_at:date,left_at:null})),created_at:date,updated_at:date}));
const amounts=[124000,68000,32000,248000];
const expenses=['Dinner at the harbour','Airport taxi for everyone','Coffee & pastries','Weekend villa deposit'].map((description,i)=>({id:i+1,recurring_expense_id:null,recurring_occurrence_on:null,expense_type:'group',group_id:1,group:{id:1,name:groups[0].name},payer:{user_id:i===0?1:2,placeholder_id:null,claimed_user_id:null,name:names[i===0?0:1]},amount_minor:amounts[i],currency_code:'MVR',reporting_amount_minor:amounts[i],reporting_currency_code:'MVR',exchange_rate:null,exchange_rate_source:'same_currency',exchange_rate_effective_date:null,description,category:['food','transport','food','travel'][i],has_receipt:false,receipt_url:null,occurred_at:date,created_by:1,splits:names.map((name,j)=>({id:j+1,user_id:j+1,placeholder_id:null,claimed_user_id:null,name,amount_owed_minor:amounts[i]/4,reporting_amount_owed_minor:amounts[i]/4,split_type:'equal',split_value:null})),created_at:date,updated_at:date}));
const balances={groups:groups.map((g,i)=>({group_id:g.id,name:g.name,currency_code:g.reporting_currency_code,balance_minor:[186000,-4500,0][i],archived_at:null})),direct:[{participant:{key:'user:2',user_id:2,placeholder_id:null,name:names[1]},currency_code:'MVR',balance_minor:-25000}],totals_by_currency:[{currency_code:'MVR',balance_minor:161000},{currency_code:'USD',balance_minor:-4500}]};
const activity=expenses.map((e,i)=>({id:i+1,group_id:1,group:{id:1,name:groups[0].name},actor:{id:1,name:names[0]},subject:{type:'expense',id:e.id},event:'expense.created',metadata:{description:e.description,amount_minor:e.amount_minor,currency_code:e.currency_code},created_at:date}));
const page=(data)=>({data,links:{next:null,prev:null},meta:{current_page:1,last_page:1,per_page:100,total:data.length}});
function respond(url,empty=false){const u=new URL(url,'http://localhost'),p=u.pathname.replace(/^.*\/api\/v1/,'');
if(p==='/me')return {data:user};if(p==='/auth/login')return {data:{user,token:'local-visual-review'}};
if(p==='/expense-categories')return {data:['Food','Transport','Home','Travel','Other'].map(name=>({id:null,name,archived_at:null})),recent:['food']};
if(p==='/currencies')return {data:[{code:'MVR',name:'Maldivian Rufiyaa',symbol:'Rf',minor_unit_factor:100},{code:'USD',name:'US Dollar',symbol:'$',minor_unit_factor:100},{code:'EUR',name:'Euro',symbol:'€',minor_unit_factor:100},{code:'JPY',name:'Japanese Yen',symbol:'¥',minor_unit_factor:1}]};
if(p==='/lending/overview')return {data:{balances:[],attention_counts:{repayments:0,invitations:0,acknowledgements:0,corrections:0,disputed:0,overdue:0}}};
if(p==='/balances')return {data:empty?{groups:[],direct:[],totals_by_currency:[]}:balances};
if(p==='/groups')return page(empty?[]:groups.filter(g=>(u.searchParams.get('status')!=='archived')&&g.name.toLowerCase().includes((u.searchParams.get('q')||'').toLowerCase())));if(/^\/groups\/\d+$/.test(p))return {data:groups[Number(p.split('/')[2])-1]??groups[0]};
if(/^\/groups\/\d+\/spending$/.test(p)){
const groupId=Number(p.split('/')[2]), group=groups.find(group=>group.id===groupId)??groups[0];
const rows=empty?[]:expenses.filter(expense=>expense.group_id===groupId), categories=new Map();
for(const expense of rows){const key=expense.category??null, category=categories.get(key)??{category:key,total_minor:0,expense_count:0};category.total_minor+=expense.reporting_amount_minor;category.expense_count++;categories.set(key,category);}
return {data:{group_id:groupId,currency_code:group.reporting_currency_code,total_minor:rows.reduce((total,expense)=>total+expense.reporting_amount_minor,0),your_share_minor:rows.reduce((total,expense)=>total+expense.splits.filter(split=>split.user_id===user.id).reduce((share,split)=>share+split.reporting_amount_owed_minor,0),0),expense_count:rows.length,categories:[...categories.values()].sort((a,b)=>b.total_minor-a.total_minor)}};
}
if(p.endsWith('/balances'))return {data:{group_id:1,currency_code:'MVR',members:names.map((name,i)=>({member_id:i+1,participant:{key:`user:${i+1}`,user_id:i+1,placeholder_id:null,name},balance_minor:empty?0:[186000,-100000,-60000,-26000][i]})),suggested_settlements:empty?[]:[{from:'user:2',to:'user:1',amount_minor:100000},{from:'user:3',to:'user:1',amount_minor:60000},{from:'user:4',to:'user:1',amount_minor:26000}]}};
if(p==='/expenses'||p.endsWith('/expenses'))return page(empty?[]:u.searchParams.get('expense_type')&&u.searchParams.get('expense_type')!=='group'?[]:expenses.slice(0,Number(u.searchParams.get('per_page')||100)));if(/^\/expenses\/\d+$/.test(p))return {data:expenses[0]};
if(p==='/activity'||p.endsWith('/activity'))return page(empty?[]:activity);
if(p==='/friends')return page(empty?[]:[{id:1,friend:{id:2,name:names[1],email:'aishath@example.test'},status:'accepted',direction:'outgoing',accepted_at:date,created_at:date}]);
if(p.includes('notification-preferences'))return {data:{expense_created:true,payment_received:true,settle_up_reminders:true,groups:[]}};
if(p==='/search')return {data:{groups:empty?[]:groups,expenses:empty?[]:expenses,friends:[]}};
return page([]);
}
module.exports={respond,expenses};
