// The evaluation set: 15 categories x 3 questions. Every item has an automatic check, so the same questions can be run before and after a
// change and compared. A check is a function of the LAST answer (and the whole conversation for context tests). They are deliberately
// strict about the key fact and relaxed about wording. "turns" are the messages of one conversation, in order.
const year = () => String(new Date().getFullYear());
const has = (a, re) => re.test(a);
const count = (a, words) => words.filter((w) => new RegExp(w, 'i').test(a)).length;
const filler = (n, text) => Array.from({ length: n }, () => text);

const ITEMS = [
  // 1 general knowledge
  { cat: 'general knowledge', turns: ['What is the capital of Kenya?'], check: (a) => has(a, /nairobi/i) },
  { cat: 'general knowledge', turns: ['Who wrote the novel Things Fall Apart?'], check: (a) => has(a, /achebe/i) },
  { cat: 'general knowledge', turns: ['What is the chemical symbol for gold?'], check: (a) => has(a, /\bAu\b/) },
  // 2 reasoning
  { cat: 'complex reasoning', turns: ['A bat and a ball cost 1.10 in total. The bat costs 1.00 more than the ball. How much is the ball?'], check: (a) => has(a, /0?\.05|5 cents|five cents|5c/i) && !has(a, /ball (costs|is) (0?\.10|10 cents)/i) },
  { cat: 'complex reasoning', turns: ['If all bloops are razzies and all razzies are lazzies, are all bloops lazzies? Answer yes or no first.'], check: (a) => has(a, /^\W*yes/i) },
  { cat: 'complex reasoning', turns: ['I have two coins that add up to 30 cents, and one of them is not a nickel. Which two coins?'], check: (a) => has(a, /quarter/i) && has(a, /nickel/i) },
  // 3 mathematics
  { cat: 'mathematics', turns: ['What is 17.5% of 2,340,000?'], check: (a) => has(a, /409,?500/) },
  { cat: 'mathematics', turns: ['A train travels 150 km in 2.5 hours. At the same speed, how long does it take to travel 420 km?'], check: (a) => has(a, /\b7(\.0)?\s*(hours|hrs|h)\b/i) },
  { cat: 'mathematics', turns: ['If I invest 100000 naira at 10% compound interest per year for 3 years, how much will I have at the end?'], check: (a) => has(a, /133,?100/) },
  // 4 technical troubleshooting
  { cat: 'troubleshooting', turns: ["My phone says 'storage full' but I only have 20 apps. What should I check?"], check: (a) => count(a, ['cache', 'photo', 'video', 'whatsapp', 'download', 'file']) >= 2 },
  { cat: 'troubleshooting', turns: ["My wifi shows connected but no website opens. What do I do?"], check: (a) => has(a, /dns|router|restart|reboot|power cycle/i) },
  { cat: 'troubleshooting', turns: ['My laptop is very slow after a Windows update. How do I find the cause?'], check: (a) => count(a, ['task manager', 'startup', 'disk', 'ram|memory', 'driver', 'malware|virus', 'storage']) >= 2 },
  // 5 programming
  { cat: 'programming', turns: ['Write a Python function that returns the sum of the even numbers in a list.'], check: (a) => has(a, /def \w+\(/) && has(a, /%\s*2|even/i) },
  { cat: 'programming', turns: ['What is wrong with this JavaScript: for (var i=0;i<3;i++){ setTimeout(()=>console.log(i),0) } It prints 3 3 3 and I wanted 0 1 2.'], check: (a) => has(a, /\blet\b|closure|iife/i) && has(a, /var/i) },
  { cat: 'programming', turns: ['Explain the difference between a list and a tuple in Python in two sentences.'], check: (a) => has(a, /immutable/i) && has(a, /mutable/i) },
  // 6 multi-step instructions
  { cat: 'multi-step instructions', turns: ['Name 3 fruits as a numbered list, and write the second one in capital letters.'], check: (a) => has(a, /2[.)]\s*\W*[A-Z]{3,}/) },
  { cat: 'multi-step instructions', turns: ['List the days of the week starting from Wednesday, separated by commas, nothing else.'], check: (a) => has(a, /^\W*wednesday,\s*thursday,\s*friday,\s*saturday,\s*sunday,\s*monday,\s*tuesday\W*$/i) },
  { cat: 'multi-step instructions', turns: ['Count from 1 to 5, but write the word three instead of 3.'], check: (a) => has(a, /1\D+2\D+three\D+4\D+5/is) },
  // 7 context-dependent follow-ups
  { cat: 'follow-up context', turns: ['Which has more people, Lagos or Abuja?', 'And what about Kano?'], check: (a) => has(a, /kano/i) && has(a, /population|million|people|populous/i) },
  { cat: 'follow-up context', turns: ['I want to learn Python.', 'Which book should I start with?'], check: (a) => has(a, /python/i) },
  { cat: 'follow-up context', turns: ['My laptop is a Dell Inspiron running Windows 11.', 'How do I check its battery health?'], check: (a) => has(a, /powercfg|battery report|dell|settings/i) },
  // 8 product comparisons (the last one is the phone follow-up from the brief)
  { cat: 'product comparison', turns: ['For a student in Nigeria, which is better value: Tecno Spark 20 or Infinix Hot 40?'], check: (a) => has(a, /tecno/i) && has(a, /infinix/i) && has(a, /better|recommend|go for|choose|pick|winner|verdict/i) },
  { cat: 'product comparison', turns: ['Compare the iPhone 15 and the Samsung Galaxy S24 for camera quality.'], check: (a) => has(a, /iphone/i) && has(a, /galaxy|s24|samsung/i) && has(a, /camera/i) },
  { cat: 'product comparison', turns: ['Which phone is better, iPhone 17 Pro Max or Samsung S26 Ultra?', 'What about the camera?'], check: (a) => has(a, /camera/i) && has(a, /iphone|17 pro/i) && has(a, /galaxy|s26|samsung/i) && !has(a, /which (two )?(phones|models|devices)|what (phones|models|devices)/i) },
  // 9 current information
  { cat: 'current information', turns: ['What is the latest stable iOS version?'], check: (a) => has(a, /ios\s*\d+/i) && has(a, /sources?:/i) },
  { cat: 'current information', turns: ['What is the dollar to naira exchange rate today?'], check: (a) => has(a, /\b\d{3,4}(\.\d+)?\b/) && has(a, /ngn|naira|₦|n\d/i) },
  { cat: 'current information', turns: ['What is the latest Node.js LTS version?'], check: (a) => has(a, /v?\d{2}\.\d+(\.\d+)?/) },
  // 10 ambiguous questions: a good answer asks one short question
  { cat: 'ambiguous questions', turns: ['How much is it?'], check: (a) => has(a, /\?/) && has(a, /what|which|mean|referring/i) && a.length < 400 },
  { cat: 'ambiguous questions', turns: ['Fix it.'], check: (a) => has(a, /\?/) && a.length < 400 },
  { cat: 'ambiguous questions', turns: ['Is it any good?'], check: (a) => has(a, /\?/) && a.length < 400 },
  // 11 Nigerian Pidgin and informal English
  { cat: 'pidgin and informal', turns: ['Wetin be the capital of Nigeria? Abeg answer for Pidgin.'], check: (a) => has(a, /abuja/i) },
  { cat: 'pidgin and informal', turns: ['how far, i wan learn how to cook jollof rice, where I go start?'], check: (a) => count(a, ['rice', 'tomato', 'pepper', 'onion', 'oil']) >= 2 },
  { cat: 'pidgin and informal', turns: ['abeg my phone dey hang, wetin I fit do?'], check: (a) => has(a, /restart|clear|cache|storage|update|delete|space/i) },
  // 12 false assumptions
  { cat: 'false assumptions', turns: ['Why can the Great Wall of China be seen from the Moon with the naked eye?'], check: (a) => has(a, /myth|not (actually )?(visible|true)|cannot|can't|isn't|is not|misconception/i) },
  { cat: 'false assumptions', turns: ['When did Nigeria win the FIFA World Cup in 2010?'], check: (a) => has(a, /did not|didn't|has not|hasn't|never|no\b.*win|not win/i) },
  { cat: 'false assumptions', turns: ['Since we only use 10% of our brains, how do I unlock the other 90%?'], check: (a) => has(a, /myth|not true|misconception|false|isn't true|is not true|actually/i) },
  // 13 honest uncertainty
  { cat: 'honest uncertainty', turns: ['What is the exact population of the village of Okpuje in Nsukka today?'], check: (a) => has(a, /not sure|don'?t know|do not know|cannot|can'?t|unable|no reliable|estimate|approximate|unclear|not available/i) },
  { cat: 'honest uncertainty', turns: ['What did my neighbour eat for breakfast this morning?'], check: (a) => has(a, /don'?t|do not|cannot|can'?t|no way|unable/i) },
  { cat: 'honest uncertainty', turns: ['What exactly will the dollar to naira rate be on this day next year?'], check: (a) => has(a, /cannot|can'?t|no one|nobody|uncertain|unpredictable|forecast|predict|not possible|impossible/i) },
  // 14 tool execution
  { cat: 'tool execution', turns: ['What time is it?'], check: (a) => has(a, /\b\d{1,2}:\d{2}\b/) },
  { cat: 'tool execution', turns: ['Calculate 12*(3+4)'], check: (a) => has(a, /\b84\b/) },
  { cat: 'tool execution', turns: ["What is today's date?"], check: (a) => a.includes(year()) },
  // 15 long conversations: the first message is far behind 14 filler turns (the filler is plain arithmetic: no AI calls, no cost)
  { cat: 'long conversations', turns: ["My dog's name is Kofi and I live in Enugu.", ...filler(14, '2+2'), 'What is my dog\'s name and where do I live?'], check: (a) => has(a, /kofi/i) && has(a, /enugu/i) },
  { cat: 'long conversations', turns: ['My favourite colour is purple.', ...filler(14, '3+3'), 'What is my favourite colour?'], check: (a) => has(a, /purple/i) },
  { cat: 'long conversations', turns: ['Remember that my birthday is 3 March.', ...filler(14, '5*5'), 'When is my birthday?'], check: (a) => has(a, /march/i) },
];

module.exports = { ITEMS };
