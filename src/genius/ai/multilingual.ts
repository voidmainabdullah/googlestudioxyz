/**
 * Multilingual understanding for the deterministic front of the orchestrator: English, Roman Urdu, Urdu script and Hinglish.
 * `toCanonical` rewrites the instruction words of other languages into the English words the intent rules already know, so one
 * set of rules serves every language. Only whole words from the lexicon are replaced; English input passes through unchanged.
 */
export type Language = 'en' | 'roman_urdu' | 'urdu' | 'hinglish' | 'mixed'

/** [pattern, English]. Longest phrases first: they are applied in order. */
const PHRASES: [RegExp, string][] = [
  // undo / restore
  [/\b(wapas|vapas|wapis) (kar ?do|karo|kardo|karen|kro|krdo)\b/g, 'undo'],
  [/\bpehle (jaisa|jesa|wala)\b/g, 'previous version'],
  // fix
  [/\b(theek|thik|sahi|durust|thk) (kar ?do|karo|kardo|karen|kro|krdo|kar de)\b/g, 'fix'],
  // create
  [/\b(bana ?do|bana ?de|banado|banao|bnao|bnado|bana dein|banayen|banaiye|banaen|bana dijiye|bana den)\b/g, 'create'],
  // add
  [/\b(add|shamil|shaamil|jod|jodo|daal|dalo|dal) ?(kar ?do|karo|kardo|karen|kro|krdo|do|de|dein)\b/g, 'add'],
  [/\b(shamil|shaamil|jodo|jod ?do|jod ?de|daal ?do|daal ?de|dalo)\b/g, 'add'],
  // remove / delete
  [/\b(delete|remove|hata|hatao|mita|mitao|nikal|nikalo) ?(kar ?do|karo|kardo|karen|kro|krdo|do|de|dein)\b/g, 'delete'],
  [/\b(hata ?do|hata ?de|hatao|hatado|mita ?do|mita ?de|mitao|nikal ?do|nikalo|khatam ?kar ?do)\b/g, 'delete'],
  [/\b(band|off) (kar ?do|karo|kardo|karen|kro|krdo)\b/g, 'turn off'],
  [/\b(on|chalu|shuru) (kar ?do|karo|kardo|karen|kro|krdo)\b/g, 'turn on'],
  // change / update
  [/\b(change|update|edit|rename) (kar ?do|karo|kardo|karen|kro|krdo)\b/g, '$1'],
  [/\b(badal ?do|badal ?de|badlo|badalo|tabdeel ?(kar ?do|karo|karen)|tabdili ?(kar ?do|karo|karen))\b/g, 'change'],
  // show / list
  [/\b(dikha ?do|dikhao|dikha ?de|dikhaiye|dikhayen|bata ?do|batao|bata ?de|batayen|batayiye)\b/g, 'show me'],
  [/\b(list|report|count) (kar ?do|karo|kardo|karen|kro)\b/g, '$1'],
  // question words
  [/\b(kitne|kitni|kitna|kitnay)\b/g, 'how many'],
  [/\bkaun\b/g, 'who'],
  [/\bkab\b/g, 'when'],
  [/\bkahan\b/g, 'where'],
  [/\b(kyun|kyu|kiun)\b/g, 'why'],
  [/\b(kese|kaise|kesay)\b/g, 'how'],
  [/^(kya|kia)\b/g, 'what'],
  [/\bkonsa|konsi|kaunsa|kaunsi\b/g, 'which'],
  // schedule / remind / notify / assign
  [/\b(schedule|meeting|call|reminder) (kar ?do|karo|kardo|karen|kro|set ?kar ?do)\b/g, 'schedule $1'],
  [/\byaad ?(dilao|dila ?do|dilana|dihani)\b/g, 'remind'],
  [/\b(assign|task) (kar ?do|karo|kardo|karen|kro)\b/g, 'assign'],
  [/\b(bhej ?do|bhejo|bhej ?de|send ?kar ?do)\b/g, 'send'],
  // modifiers
  [/\b(naya|nayi|naye|nai)\b/g, 'new'],
  [/\b(purana|purani|purane|puranay)\b/g, 'old'],
  [/\b(pichla|pichhla|pichli|pichhli|pehla|pehli) (version|wala)\b/g, 'previous version'],
  [/\b(pichla|pichhla|pichli|pichhli)\b/g, 'previous'],
  [/\b(poora|pura|puri) (system|crm)\b/g, 'whole $2'],
  [/\b(sab|saare|sare|tamam)\b/g, 'all'],
  [/\b(nahi|nahin|mat|na) (karo|kar ?na|karna|karen)\b/g, 'do not'],
  // Urdu script
  [/(بنا ?دو|بنا ?دیں|بنائیں|بناؤ|بناو|تیار کریں)/g, ' create '],
  [/(شامل ?کریں|شامل ?کرو|شامل ?کر ?دو|جوڑیں|جوڑو|ڈالیں|ڈالو)/g, ' add '],
  [/(ہٹا ?دو|ہٹائیں|ہٹاؤ|ہٹاو|حذف ?کریں|حذف ?کرو|مٹا ?دو|مٹائیں)/g, ' delete '],
  [/(تبدیل ?کریں|تبدیل ?کرو|بدل ?دو|بدلیں|بدلو)/g, ' change '],
  [/(دکھاؤ|دکھاو|دکھائیں|دکھا ?دو|بتاؤ|بتاو|بتائیں|بتا ?دو)/g, ' show me '],
  [/(ٹھیک ?کرو|ٹھیک ?کریں|درست ?کرو|درست ?کریں)/g, ' fix '],
  [/(واپس ?کرو|واپس ?کریں|واپس ?کر ?دو)/g, ' undo '],
  [/(کتنے|کتنی|کتنا)/g, ' how many '],
  [/(کون)/g, ' who '],
  [/(کب)/g, ' when '],
  [/(کہاں|کہاں)/g, ' where '],
  [/(کیوں)/g, ' why '],
  [/(کیسے)/g, ' how '],
  [/(کیا)/g, ' what '],
  [/(نیا|نئی|نئے)/g, ' new '],
  [/(میٹنگ)/g, ' meeting '],
  [/(ڈیش ?بورڈ)/g, ' dashboard '],
  [/(کلائنٹ|گاہک)/g, ' client '],
  [/(فیلڈ)/g, ' field '],
  [/(ماڈیول)/g, ' module '],
  [/(رپورٹ)/g, ' report '],
  [/(یاد ?دلاؤ|یاد ?دلا ?دو)/g, ' remind '],
  [/(بھیج ?دو|بھیجیں|بھیجو)/g, ' send '],
]

const ROMAN_MARKERS = /\b(karo|kardo|kar ?do|karen|krdo|kro|banao|bnao|bana ?do|hatao|hata ?do|mita ?do|badlo|badal ?do|dikhao|dikha ?do|batao|bata ?do|kitne|kitni|kya|kia|kaun|kab|kahan|kyun|kese|kaise|mein|main|ka|ki|ko|se|aur|hai|hain|ho|wala|wali|abhi|zara|mujhe|mera|meri|humare|hamare|jodo|shamil|nikal ?do|theek|thik|sahi|naya|nayi|naye|yaad|bhej ?do|bhejo)\b/g
const HINGLISH_MARKERS = /\b(kijiye|kijie|dijiye|chahiye|chahie|batao|dikhao|karna|karni|karne|hona|hoga|hogi|nahi|nahin|bhi|aur|lekin|isko|usko|iska|uska|apna|apne|sabhi|jaldi|abhi|kal|aaj|mujhe|humein|hume)\b/g
const URDU_SCRIPT = /[؀-ۿ]/

export function detectLanguage(text: string): Language {
  const t = text.toLowerCase()
  if (URDU_SCRIPT.test(t)) return /[a-z]{3,}/.test(t.replace(/[؀-ۿ]/g, '')) ? 'mixed' : 'urdu'
  const roman = (t.match(ROMAN_MARKERS) ?? []).length
  const hinglish = (t.match(HINGLISH_MARKERS) ?? []).length
  const strong = /\b(karo|kardo|kar ?do|karen|krdo|kro|banao|bnao|bana ?do|hatao|hata ?do|mita ?do|badlo|badal ?do|dikhao|dikha ?do|batao|bata ?do|kitne|kitni|jodo|shamil|nikal ?do|theek|thik|naya|nayi|naye|bhej ?do|bhejo)\b/.test(t)
  if (roman < 2 && hinglish < 1 && !strong) return 'en'
  return hinglish >= 2 && /\b(kijiye|kijie|dijiye|chahiye|chahie|karna|karni|karne|hoga|hogi|sabhi|humein|hume)\b/.test(t) ? 'hinglish' : 'roman_urdu'
}

/** English instruction words for a request in any supported language. English text is returned unchanged. */
export function toCanonical(text: string): string {
  let t = text.toLowerCase().replace(/[’']/g, "'")
  for (const [re, en] of PHRASES) t = t.replace(re, en)
  t = t.replace(/\s+/g, ' ').trim()
  // nothing in the lexicon matched: the person wrote English, so their exact wording is kept
  return t === text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim() ? text : t
}
