// The owner chooses one club at a time. Navigation remounts the whole app
// with that club's Supabase context, scoped caches and subscriptions.
(function(){
  'use strict';
  const {createElement:h,useEffect,useState}=window.React;

  function OwnerPicker({db,club,onSwitch}){
    const [revision,refresh]=useState(0);
    const [result,setResult]=useState({loading:true});
    useEffect(()=>{
      let live=true;
      async function load(){
        setResult({loading:true});
        try{
          const query=db.rpc('owner_home_clubs');
          const {data,error}=await (query.abortSignal&&window.AbortSignal?.timeout
            ?query.abortSignal(AbortSignal.timeout(15000)):query);
          if(error||!Array.isArray(data))throw Error('Club list unavailable');
          const rows=data.filter(item=>Number.isSafeInteger(item?.id)&&item.id>0&&typeof item.name==='string');
          if(live)setResult({rows});
        }catch{
          if(live)setResult({failed:true});
        }
      }
      load();
      return ()=>{live=false;};
    },[db,revision]);

    const rows=result.rows||[];
    const choices=rows.filter(item=>item.id!==club.id);
    function choose(event){
      const next=Number(event.target.value);
      if(choices.some(item=>item.id===next))onSwitch(next);
    }
    const label='מעבר בין קבוצות';
    return h('div',{className:'yfh-club',dir:'rtl'},
      h('div',{className:'yfh-id'},
        h('span',{className:'yfh-logo',style:{background:club.color},'aria-hidden':true},club.logo),
        h('div',null,h('strong',{dir:'auto'},club.name),
          h('small',null,'קבוצה '+club.id+' · מנהל האתר',club.frozen&&h('b',null,' · מוקפאת')))),
      h('div',{className:'yfh-tools'},
        h('select',{'aria-label':label,value:'',disabled:!choices.length,onChange:choose},
          h('option',{value:'',disabled:true},label+(rows.length>1?' ('+rows.length+')':'')),
          rows.map(item=>h('option',{key:item.id,value:item.id,disabled:item.id===club.id},
            item.logo+' '+item.id+' · '+item.name+(item.frozen?' · מוקפאת':'')+(item.id===club.id?' · נוכחית':'')))),
        h('button',{type:'button','aria-label':'רענון רשימת הקבוצות',title:'רענון רשימת הקבוצות',
          onClick:()=>refresh(n=>n+1),disabled:result.loading},
          h('svg',{'aria-hidden':true,width:19,height:19,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
            strokeWidth:2,strokeLinecap:'round',strokeLinejoin:'round'},
            h('path',{d:'M20 5v6h-6 M20 11a8 8 0 1 0-1.2 5.2'})))),
      result.failed&&h('p',{role:'alert'},'טעינת הקבוצות נכשלה. לחצו על רענון כדי לנסות שוב.'),
      result.rows&&!choices.length&&h('p',{role:'status'},'אין כרגע קבוצות נוספות'));
  }

  window.LeagueHomeClubSwitch=function LeagueHomeClubSwitch({db,club,onSwitch}){
    return club?.owner===true?h(OwnerPicker,{key:club.id,db,club,onSwitch}):null;
  };
})();
