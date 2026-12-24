import {lazy,type ComponentType} from 'react';
import type {ScreenId} from './registry';
import {ClassicClockScreen} from '../ClassicClockScreen';
import * as clocks from '../screens/Clocks';
import * as markets from '../screens/Markets';
export const components:Record<ScreenId,ComponentType>={
CLASSIC:ClassicClockScreen,
DIGITAL:clocks.Digital,
TRADER:markets.Trader,
COMMODITIES:markets.Commodities,
CRYPTO:markets.Crypto,
PORTFOLIO:lazy(()=>import('../screens/Portfolio')),
CHART:lazy(()=>import('../screens/Chart')),
NEWS:lazy(()=>import('../screens/News')),
WORLD_CLOCK:clocks.World,
MINIMAL:clocks.Minimal,
NIGHT:clocks.Night,
SETTINGS:lazy(()=>import('../screens/Settings'))
};
