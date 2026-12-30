// Navigate only to locally remembered player clubs. The destination checks
// its own availability, membership and approval in a fresh app instance.
(function(){
  'use strict';
  const {createElement:h,useEffect,useState}=window.React;
  window.LeaguePlayerClubs=function LeaguePlayerClubs({player}){
    // A player change in another tab must not reveal the new player's clubs here.
    const [phone]=useState(player.read);
    const readChoices=()=>phone && player.read()===phone ? player.otherClubs() : [];
    const [choices,setChoices]=useState(readChoices);
    useEffect(()=>{
      function refresh(){setChoices(readChoices());}
      window.addEventListener('storage',refresh);
      window.addEventListener('pageshow',refresh);
      window.addEventListener('focus',refresh);
      return ()=>{
        window.removeEventListener('storage',refresh);
        window.removeEventListener('pageshow',refresh);
        window.removeEventListener('focus',refresh);
      };
    },[player,phone]);
    if(!choices.length)return null;
    function choose(event){
      const id=Number(event.target.value);
      const latest=readChoices();
      if(latest.some(club=>club.id===id))window.location.assign('/?club='+id);
      else setChoices(latest);
    }
    const label='הקבוצות שלי במכשיר הזה';
    return h('select',{className:'player-clubs',value:'','aria-label':label,onChange:choose},
      h('option',{value:'',disabled:true},label),
      choices.map(({id,name})=>h('option',{key:id,value:id},
        'קבוצה '+id+(name?' · '+name:''))));
  };
})();
