/* Blocked words become stars in the embed too, one star per letter.
   The same list and the same folding as the app, so a word that is
   hidden on the site is hidden here as well. */
const PROFANITY_WORDS = new Set([
  "fuck","fucked","fucker","fucking","motherfucker","motherfuckers","fucktard","clusterfuck",
  "shit","shitty","bullshit","shithead","dipshit","horseshit",
  "bitch","bitches","bitchy","asshole","assholes","bastard","bastards","damn","damned","goddamn","goddamned",
  "hell","cunt","cunts","whore","whores","slut","sluts","dick","dicks","cock","cocks",
  "pussy","nigger","niggers","nigga","niggas","faggot","faggots","ass","arse","porn","dildo",
  "wanker","twat","prick","bollocks","dumbass","jackass","smartass","skank",
  "retard","retarded","rape","rapist","pedophile","pedo","tranny","dyke","kike","spic","chink","gook",
  "hoe","hoes",
]);
const PROFANITY_STEMS = ["fuck", "shit", "bitch", "cunt", "nigg", "fagg"];
const LETTER_LOOKALIKES = {
  "\u0430":"a","\u0435":"e","\u043e":"o","\u0440":"p","\u0441":"c","\u0443":"y","\u0445":"x","\u0456":"i","\u0455":"s",
  "\u0458":"j","\u0501":"d","\u0261":"g","\u04bb":"h","\u04cf":"l","\u03bd":"v","\u03b1":"a","\u03bf":"o","\u03b9":"i",
  "\u03ba":"k","\u03c1":"p","\u03c4":"t","\u03c5":"u","\u03bc":"u","\u00b5":"u","\u0251":"a","\u1d00":"a","\u028f":"y",
  "\u222a":"u","\u03bc":"u","\u00b5":"u","\u0251":"a",
};
function foldLetters(text) {
  return String(text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, "")
    .toLowerCase()
    .replace(/[^\x00-\x7f]/g, (ch) => LETTER_LOOKALIKES[ch] || ch);
}
function swearKey(token) {
  return foldLetters(token).replace(/0/g, "o").replace(/1/g, "i").replace(/3/g, "e")
    .replace(/4/g, "a").replace(/5/g, "s").replace(/7/g, "t").replace(/@/g, "a").replace(/\$/g, "s");
}
function isBlockedWord(word) {
  const key = swearKey(word);
  if (PROFANITY_WORDS.has(key)) return true;
  return PROFANITY_STEMS.some((stem) => key.includes(stem));
}
export function censorText(text) {
  if (!text) return "";
  return String(text).split(/(\s+)/).map((part) => {
    if (!part) return part;
    const m = part.match(/^([^\p{L}\p{N}@$]*)([\p{L}\p{N}@$]+)([^\p{L}\p{N}@$]*)$/u);
    if (m && isBlockedWord(m[2])) return m[1] + "*".repeat(m[2].length) + m[3];
    return part;
  }).join("");
}
export function escHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
