/** Internal decimal arithmetic shared by the numeric controls. No user callbacks. */
export interface NumberRules {
 min?:number;
 max?:number;
 step:number;
 valid:boolean;
 error?:string;
}

export function numberRules({min,max,step=1}:{min?:number;max?:number;step?:number}):NumberRules {
 const valid=(min===undefined||Number.isFinite(min))&&(max===undefined||Number.isFinite(max))
  &&Number.isFinite(step)&&step>0&&(min===undefined||max===undefined||min<=max);
 return {min,max,step,valid,error:valid?undefined:'数值范围或步长无效，请检查 min、max 和 step。'};
}

function places(value:number):number {
 const [mantissa='',exponent='0']=String(value).toLowerCase().split('e');
 return Math.max(0,(mantissa.split('.')[1]?.length??0)-Number(exponent));
}
function integer(value:number,precision:number):bigint {
 const [mantissa='',exponent='0']=String(value).toLowerCase().split('e');
 const decimals=mantissa.split('.')[1]?.length??0;
 return BigInt(mantissa.replace('.',''))*10n**BigInt(precision+Number(exponent)-decimals);
}
function floorDivide(value:bigint,divisor:bigint):bigint {
 const quotient=value/divisor;
 return value<0n&&value%divisor!==0n?quotient-1n:quotient;
}

/** Nearest min-anchored grid point, ties towards +Infinity, inside finite bounds.
 * Decimal scaling uses the shortest round-trippable JS number spelling. This
 * avoids floating tails and remains bounded even at MIN_VALUE/MAX_VALUE.
 */
export function normalizeNumber(value:number,rules:NumberRules,offset=0):number|null {
 if(!rules.valid||!Number.isFinite(value)||!Number.isSafeInteger(offset))return null;
 const lower=rules.min??-Number.MAX_VALUE,upper=rules.max??Number.MAX_VALUE,anchor=rules.min??0;
 const precision=Math.max(...[value,lower,upper,anchor,rules.step].map(places));
 const start=integer(anchor,precision),step=integer(rules.step,precision);
 const raw=integer(value,precision)-start;
 const floor=floorDivide(raw,step);
 let index=floor+(2n*(raw-floor*step)>=step?1n:0n)+BigInt(offset);
 const first=-floorDivide(-(integer(lower,precision)-start),step);
 const last=floorDivide(integer(upper,precision)-start,step);
 if(index<first)index=first;
 if(index>last)index=last;
 const result=Number(`${start+index*step}e-${precision}`);
 return Number.isFinite(result)?(Object.is(result,-0)?0:result):null;
}

export function stepNumber(value:number|null,direction:1|-1,rules:NumberRules):number|null {
 const base=normalizeNumber(value??rules.min??0,rules);
 // Clamp a finite draft to the valid grid before moving, so an out-of-range
 // draft can step back inside the range instead of staying at its endpoint.
 return base===null?null:normalizeNumber(base,rules,value===null?0:direction);
}

/** null is intentionally empty, undefined is invalid text; never parse prefixes. */
export function parseNumberDraft(draft:string):number|null|undefined {
 const text=draft.trim();
 if(!text)return null;
 if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text))return undefined;
 const value=Number(text);
 return Number.isFinite(value)?value:undefined;
}
