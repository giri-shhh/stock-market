
import {Clock, Timer, Activity, Gem, Bitcoin, Wallet, ChartCandlestick, Newspaper, Globe, Focus, Moon, Settings, type LucideIcon} from 'lucide-react';



function screen(name:string, icon:LucideIcon, description:string,
  instruments:string[]=[], capabilities:string[]=[], rotate=false, duration=30) {
  return {name, icon, description, instruments, capabilities, rotate, duration};
}
const definitions = {
  CLASSIC: screen('Classic',Clock, 'Analog & markets',['nifty','sensex','gold','silver'],[],true,60),
  DIGITAL: screen('Digital',Timer, 'Local time & quotes',['nifty','sensex','gold','silver'],[],true),
  TRADER: screen('Trader',Activity, 'Indices & open interest',['nifty','bank-nifty','sensex','india-vix'],['indices','chain'],true),
  COMMODITIES: screen('Commodities',Gem, 'Front contracts',['gold','silver','crude-oil','natural-gas'],['mcx'],true),
  CRYPTO: screen('Crypto',Bitcoin, 'Rolling 24 hours',['BTCINR','ETHINR','SOLINR','XRPINR'],['spot'],true),
  PORTFOLIO: screen('Portfolio',Wallet, 'Private holdings',[],['owner']),
  CHART: screen('Chart',ChartCandlestick, 'Price history',['nifty'],['history']),
  NEWS: screen('News',Newspaper, 'Market headlines',[],['news']),
  WORLD_CLOCK: screen('World Clock',Globe, 'Global sessions',['nifty','ftse','spx','nikkei-225']),
  MINIMAL: screen('Minimal',Focus, 'Time only'),
  NIGHT: screen('Night',Moon, 'Low light'),
  SETTINGS: screen('Settings',Settings, 'Device preferences'),
};
export type ScreenId=keyof typeof definitions;
export const ids=Object.keys(definitions) as ScreenId[];
export const screens=ids.map((id,index)=>Object.freeze({
  ...definitions[id],id,defaultOrder:index,defaultEnabled:id!=='PORTFOLIO',
  sensitive:id==='PORTFOLIO',requiresAuthentication:id==='PORTFOLIO',
  supportsAutoRotation:!['NIGHT','SETTINGS','CHART'].includes(id),
}));
export type DeviceScreenDefinition=typeof screens[number];
export const definition=(id:ScreenId)=>screens.find(s=>s.id===id)!;
export const configurable:ScreenId[]=['CLASSIC','DIGITAL','COMMODITIES','CRYPTO','MINIMAL'];
