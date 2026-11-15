import {test} from '@playwright/test';
import path from 'node:path';
import {checkLongSelectConsumer} from '../../scripts/package-consumer-select-long-value.mjs';
const fixture=`/@fs/${path.resolve('tests/visual-fixtures/select-long-value.html').replaceAll('\\','/')}`;
for(const theme of ['light','dark'])for(const width of [920,1280])test(`Select keeps complete long labels while selected text stays on one line / ${theme} / ${width}`,async({page})=>{
 await page.setViewportSize({width,height:width===920?620:880});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture);
 await checkLongSelectConsumer(page,{screenshot:`.local/select-sftp-resume/source-${theme}-${width}.png`});
});
