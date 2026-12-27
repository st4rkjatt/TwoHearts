export type QuestionLanguage = 'en' | 'hi';

/** Light ones only: nothing that asks for a confession, compares the two or can be got wrong. */
const QUESTIONS: ReadonlyArray<Record<QuestionLanguage, string>> = [
  { en: 'What made you smile today?', hi: 'Aaj kis baat par muskuraye?' },
  { en: 'What would you like to eat together soon?', hi: 'Jaldi saath mein kya khana hai?' },
  { en: 'Which song fits your day?', hi: 'Aaj ke din par kaunsa gaana jamta hai?' },
  {
    en: 'What is one small thing you are looking forward to?',
    hi: 'Kis chhoti si cheez ka intezaar hai?',
  },
  {
    en: 'Where would you go together for one afternoon?',
    hi: 'Ek dopahar ke liye saath kahan chaloge?',
  },
  {
    en: 'What did you see today that you wanted to show me?',
    hi: 'Aaj kya dekha jo mujhe dikhana tha?',
  },
  { en: 'Which memory of us came to mind lately?', hi: 'Hamari kaunsi yaad haal mein aayi?' },
  { en: 'Tea, coffee or something else right now?', hi: 'Abhi chai, coffee ya kuch aur?' },
  { en: 'What would make tomorrow a little easier?', hi: 'Kal ko thoda aasaan kya bana dega?' },
  { en: 'Which film should we watch next?', hi: 'Agli film kaunsi dekhein?' },
  { en: 'What is something you learned this week?', hi: 'Is hafte kya naya seekha?' },
  {
    en: 'What sound do you like to fall asleep to?',
    hi: 'Kis awaaz ke saath neend achchhi aati hai?',
  },
  { en: 'Which place in your city should I see?', hi: 'Tumhare shehar ki kaunsi jagah dikhaoge?' },
  { en: 'What are you a little proud of today?', hi: 'Aaj kis baat par thoda garv hai?' },
];

const DAY_MS = 24 * 60 * 60 * 1000;

export function questionOf(day: string, language: QuestionLanguage): { id: number; text: string } {
  const id = Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS) % QUESTIONS.length;
  return { id, text: QUESTIONS[id]![language] };
}
