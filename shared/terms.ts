export type TermSettings = { preset: 'auto' | 'testing' | 'embedded' | 'off'; custom: string };

const common = ['MySQL=my sql', 'Redis', 'SQL=s q l', 'HTTP=h t t p', 'HTTPS=h t t p s',
  'TCP=t c p', 'UDP=u d p', 'API=a p i', 'GitHub=git hub', 'Linux', 'Python', 'JavaScript=java script'];
const testing = ['Pytest=py test|派测试', 'JMeter=j meter|杰米特', 'Selenium', 'Postman=post man',
  'Playwright=play wright', 'Jenkins', 'CI/CD=ci cd|c i c d', 'Mock', '幂等性=密等性|幂等姓',
  '幂等接口=密等接口', '接口断言=接口段言', '参数化=参树化'];
const embedded = ['FreeRTOS=free rtos|free r t o s', 'STM32=stm 32|s t m 32|stm三十二',
  'UART=u a r t', 'SPI=s p i', 'I²C=i2c|i 2 c|i方c', 'DMA=d m a', 'CAN总线=can 总线|can总线',
  'Bootloader=boot loader', 'GPIO=g p i o', 'RTOS=r t o s', '看门狗=看门苟', '中断优先级=中断优先集'];

export const defaultTerms: TermSettings = { preset: 'auto', custom: '' };

/** Recognize distinctive spellings only. Never replace ordinary words like "can". */
export function materialTerms(material: string): string[] {
  const words = material.slice(0, 30000).match(/[a-zA-Z][a-zA-Z0-9]{2,31}/g) ?? [];
  return [...new Set(words.filter(w => /[a-z][A-Z]|[A-Z].*\d|^[A-Z]{3,}$/.test(w) &&
    !/^(CAN|AND|THE|FOR|WITH|HOW|YOU|OUR|NOT|ALL|WAS|ARE|BUT|USE|END|THIS|TEST|JOB|NEW|YES|ANY)$/i.test(w)))].slice(0, 60);
}

export function makeCorrector(config: TermSettings = defaultTerms, material = '') {
  if (config.preset === 'off') return (s: string) => s;
  const entries = [...common, ...(config.preset !== 'embedded' ? testing : []),
    ...(config.preset !== 'testing' ? embedded : []), ...materialTerms(material)];
  const words = new Map<string, string>();
  for (const entry of entries) {
    const [canonical, variants] = entry.split('=');
    for (const word of [canonical, ...(variants?.split('|') ?? [])]) {
      if (!words.has(word.toLowerCase())) words.set(word.toLowerCase(), canonical);
    }
  }
  for (const line of config.custom.slice(0, 4000).split(/\r?\n/)) {
    const [from, to] = line.split('=').map(s => s.trim());
    if (from && to && from.length <= 60 && to.length <= 60) words.set(from.toLowerCase(), to);
  }
  const patterns = [...words.keys()].sort((a,b) => b.length - a.length).map(w => {
    const escaped = w.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return (/^\w/.test(w) ? '(?<!\\w)' : '') + escaped + (/\w$/.test(w) ? '(?!\\w)' : '');
  });
  const re = new RegExp(patterns.join('|'), 'gi');
  return (text: string) => text.replace(re, word => words.get(word.toLowerCase().replace(/\s+/g, ' ')) ?? word);
}
