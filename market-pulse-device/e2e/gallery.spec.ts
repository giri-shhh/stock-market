import {test,expect} from '@playwright/test';

for(const [width,height] of [[1920,720],[1280,480],[1920,1080],[2560,1440]] as const){
  test('gallery '+width+'x'+height,async({page})=>{
    test.setTimeout(90000);
    await page.setViewportSize({width,height});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.clock.setFixedTime(new Date('2026-12-24T04:38:37Z'));
    const errors:string[]=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>localStorage.setItem('market-pulse-device.preferences',JSON.stringify({
      version:1,dots:false,rows:['CLASSIC','DIGITAL','TRADER','COMMODITIES','CRYPTO','PORTFOLIO'].map(id=>({id,on:true})),
    })));
    await page.goto(height>720?'/simulator':'/');
    await page.evaluate(()=>document.fonts.ready);
    const shot=async(name:string)=>{
      await expect(page.locator('main')).toBeVisible();
      await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      await page.screenshot({path:'screenshots/m3/'+width+'x'+height+'/'+name+'.png'});
    };
    for(const id of ['CLASSIC','DIGITAL','TRADER','COMMODITIES','CRYPTO','PORTFOLIO','CHART','NEWS','WORLD_CLOCK','MINIMAL']){
      if(id!=='CLASSIC')await page.keyboard.press('ArrowRight');
      await expect(page.locator('.viewport')).toHaveAttribute('data-active',id);
      if(id==='CHART')await expect(page.locator('canvas').first()).toBeVisible();
      await shot(id);
    }
    await page.keyboard.press('n');await shot('NIGHT');
    await page.keyboard.press('Home');await page.keyboard.press('l');await shot('LAUNCHER');
    await page.keyboard.press('Escape');await page.keyboard.press('q');await shot('QUICK');
    await page.getByText('All settings',{exact:false}).click();
    await expect(page.locator('.settings')).toBeVisible();
    await shot('SETTINGS');
    await page.getByRole('button',{name:'Clock',exact:true}).click();await shot('FACES');
    expect(errors).toEqual([]);
  });
}
