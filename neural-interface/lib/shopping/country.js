import { execFile as nodeExecFile } from 'node:child_process';

// ISO 3166 territories and their customary currency (ICU/CLDR). Shared currencies
// cannot locate an owner on their own. XXX is ISO 4217's "no currency".
const currencies = new Map();
for (const entry of `
AED:AE AFN:AF ALL:AL AMD:AM AOA:AO ARS:AR AUD:AU,CC,CX,HM,KI,NF,NR,TV AWG:AW AZN:AZ BAM:BA
BBD:BB BDT:BD BHD:BH BIF:BI BMD:BM BND:BN BOB:BO BRL:BR BSD:BS BTN:BT BWP:BW BYN:BY BZD:BZ
CAD:CA CDF:CD CHF:CH,LI CLP:CL CNY:CN COP:CO CRC:CR CUP:CU CVE:CV CZK:CZ DJF:DJ DKK:DK,FO,GL
DOP:DO DZD:DZ EGP:EG ERN:ER ETB:ET
EUR:AD,AT,AX,BE,BG,BL,CY,DE,EE,ES,FI,FR,GF,GP,GR,HR,IE,IT,LT,LU,LV,MC,ME,MF,MQ,MT,NL,PM,PT,RE,SI,SK,SM,TF,VA,YT
FJD:FJ FKP:FK GBP:GB,GG,GS,IM,JE GEL:GE GHS:GH GIP:GI GMD:GM GNF:GN GTQ:GT GYD:GY HKD:HK
HNL:HN HTG:HT HUF:HU IDR:ID ILS:IL,PS INR:IN IQD:IQ IRR:IR ISK:IS JMD:JM JOD:JO JPY:JP KES:KE
KGS:KG KHR:KH KMF:KM KPW:KP KRW:KR KWD:KW KYD:KY KZT:KZ LAK:LA LBP:LB LKR:LK LRD:LR LSL:LS
LYD:LY MAD:EH,MA MDL:MD MGA:MG MKD:MK MMK:MM MNT:MN MOP:MO MRU:MR MUR:MU MVR:MV MWK:MW MXN:MX
MYR:MY MZN:MZ NAD:NA NGN:NG NIO:NI NOK:BV,NO,SJ NPR:NP NZD:CK,NU,NZ,PN,TK OMR:OM PAB:PA PEN:PE
PGK:PG PHP:PH PKR:PK PLN:PL PYG:PY QAR:QA RON:RO RSD:RS RUB:RU RWF:RW SAR:SA SBD:SB SCR:SC
SDG:SD SEK:SE SGD:SG SHP:SH SLE:SL SOS:SO SRD:SR SSP:SS STN:ST SYP:SY SZL:SZ THB:TH TJS:TJ
TMT:TM TND:TN TOP:TO TRY:TR TTD:TT TWD:TW TZS:TZ UAH:UA UGX:UG
USD:AS,BQ,EC,FM,GU,IO,MH,MP,PR,PW,SV,TC,TL,UM,US,VG,VI UYU:UY UZS:UZ VES:VE VND:VN VUV:VU WST:WS
XAF:CF,CG,CM,GA,GQ,TD XCD:AG,AI,DM,GD,KN,LC,MS,VC XCG:CW,SX XOF:BF,BJ,CI,GW,ML,NE,SN,TG
XPF:NC,PF,WF XXX:AQ YER:YE ZAR:ZA ZMW:ZM ZWG:ZW`.trim().split(/\s+/)) {
  const [currency, countries] = entry.split(':');
  for (const cc of countries.split(',')) currencies.set(cc, currency);
}

export function countryInfo(country) {
  const currency = currencies.get(country);
  if (!currency) return null;
  const { language } = new Intl.Locale('und-' + country).maximize();
  return { country, currency, locale: language + '-' + country };
}

const zones = {
  BR: 'America/Sao_Paulo America/Fortaleza America/Manaus America/Recife America/Bahia America/Belem America/Boa_Vista America/Campo_Grande America/Cuiaba America/Eirunepe America/Maceio America/Noronha America/Porto_Velho America/Rio_Branco America/Santarem America/Araguaina',
  US: 'America/New_York America/Chicago America/Denver America/Los_Angeles America/Phoenix America/Anchorage Pacific/Honolulu America/Detroit America/Indiana/Indianapolis',
  CA: 'America/Toronto America/Vancouver America/Edmonton America/Winnipeg America/Halifax America/St_Johns America/Regina',
  MX: 'America/Mexico_City America/Monterrey America/Tijuana America/Cancun America/Mazatlan',
  AR: 'America/Buenos_Aires America/Argentina/Buenos_Aires America/Argentina/Cordoba America/Cordoba America/Argentina/Mendoza',
  CL: 'America/Santiago America/Punta_Arenas Pacific/Easter', CO: 'America/Bogota', PE: 'America/Lima',
  GB: 'Europe/London', IE: 'Europe/Dublin', DE: 'Europe/Berlin Europe/Busingen', AT: 'Europe/Vienna',
  CH: 'Europe/Zurich', FR: 'Europe/Paris', ES: 'Europe/Madrid Atlantic/Canary Africa/Ceuta',
  PT: 'Europe/Lisbon Atlantic/Azores Atlantic/Madeira', IT: 'Europe/Rome', NL: 'Europe/Amsterdam',
  BE: 'Europe/Brussels', PL: 'Europe/Warsaw', SE: 'Europe/Stockholm', IN: 'Asia/Kolkata Asia/Calcutta',
  JP: 'Asia/Tokyo', KR: 'Asia/Seoul', AU: 'Australia/Sydney Australia/Melbourne Australia/Brisbane Australia/Adelaide Australia/Perth Australia/Hobart Australia/Darwin',
  NZ: 'Pacific/Auckland Pacific/Chatham', ZA: 'Africa/Johannesburg',
};
const zoneCountries = new Map(Object.entries(zones).flatMap(([cc, list]) => list.split(' ').map(zone => [zone, cc])));

function region(locale) {
  try { return new Intl.Locale(locale.trim().split(/[.@]/)[0].replaceAll('_', '-')).region; }
  catch { return undefined; }
}

function appleLocale(execFile) {
  return new Promise(resolve => {
    const result = execFile('/usr/bin/defaults', ['read', '-g', 'AppleLocale'], { timeout: 2000, encoding: 'utf8' },
      (err, stdout) => resolve(err ? '' : String(stdout).trim()));
    // Also accept promisified execFile for embedded hosts.
    if (result?.then) result.then(out => resolve(String(out?.stdout ?? out).trim()), () => resolve(''));
    else if (typeof result === 'string' || typeof result?.stdout === 'string') resolve(String(result.stdout ?? result).trim());
  }).catch(() => '');
}

export async function detectCountry({ override, savedProfileCountry, env = process.env, intl = Intl,
  platform = process.platform, execFile = nodeExecFile } = {}) {
  const signals = [];
  function add(signal, value, cc) {
    if (currencies.has(cc)) signals.push({ signal, value, country: cc });
  }
  add('override', override, override);
  add('profile', savedProfileCountry, savedProfileCountry);
  // Once the owner chooses, do not repeatedly prompt on the same OS disagreement.
  if (signals.length) {
    const { signal, country } = signals[0];
    return { ...countryInfo(country), confidence: 1, signals, source: signal, needsConfirmation: false };
  }

  const options = intl?.DateTimeFormat?.().resolvedOptions() ?? intl ?? {};
  const apple = platform === 'darwin' ? await appleLocale(execFile) : '';
  for (const [signal, value] of [['AppleLocale', apple], ['Intl', options.locale], ['LC_ALL', env.LC_ALL], ['LANG', env.LANG]]) {
    add(signal, value, region(value));
  }
  const zone = options.timeZone || env.TZ;
  add('timezone', zone, zoneCountries.get(zone));
  const strong = new Set(signals.map(s => s.country));
  const currency = env.CURRENCY || options.currency || intl?.NumberFormat?.().resolvedOptions().currency;
  const currencyMatches = [...currencies].filter(([, code]) => code === currency);
  if (currencyMatches.length === 1) add('currency', currency, currencyMatches[0][0]);
  const first = signals[0];
  const source = first?.signal === 'timezone' ? 'timezone' : 'os';
  const confidence = !first ? 0 : strong.size > 1 ? 0.5 : first.signal === 'currency' ? 0.4
    : source === 'timezone' ? 0.65 : signals.length > 1 ? 0.95 : 0.8;
  return { ...countryInfo(first?.country || 'US'), confidence, signals, source, needsConfirmation: confidence < 0.6 };
}

