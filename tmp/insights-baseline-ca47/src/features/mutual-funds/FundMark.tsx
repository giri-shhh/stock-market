import { useState } from 'react';
import { initials } from './fundFormat';

const logos: Record<string, string> = { 'HDFC Mutual Fund': '/brand/underlyings/HDFCAMC.png' };

export function FundMark({ house }: { house: string | null }) {
  const logo = house ? logos[house] : undefined;
  const [failed, setFailed] = useState<string>();
  return <span className="mf-mark" aria-hidden="true">
    {logo && logo !== failed ? <img src={logo} alt="" onError={() => setFailed(logo)} /> : initials(house)}
  </span>;
}
