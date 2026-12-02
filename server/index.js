import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import pdf from 'pdf-parse/lib/pdf-parse.js';
import mammoth from 'mammoth';
import fs from 'node:fs';

// Load the project-root .env regardless of the shell's working directory.
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envResult = dotenv.config({ path: path.join(projectRoot, '.env') });
if (envResult.error && envResult.error.code !== 'ENOENT') {
  console.error('Could not load project .env:', envResult.error.message);
}
if (!process.env.GEMINI_API_KEY) {
  console.warn('GEMINI_API_KEY is missing. Check that the project-root file is named exactly .env.');
} else {
  console.log('Gemini API key detected (value hidden).');
}
const app = express();
const port = process.env.PORT || 8787;
const maxMb = Number(process.env.MAX_FILE_MB || 4);
app.use(cors());
app.use(express.json({ limit: '4mb' }));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxMb * 1024 * 1024 } });

function splitIntoChunks(text, max = 1250) {
  const paragraphs = text.replace(/\r/g, '').split(/\n+/).map(s => s.trim()).filter(Boolean);
  const chunks = []; let current = '';
  for (const p of paragraphs) {
    if ((current + ' ' + p).length > max && current) { chunks.push(current); current = p; }
    else current += (current ? '\n' : '') + p;
  }
  if (current) chunks.push(current);
  if (!chunks.length && text.trim()) chunks.push(text.trim().slice(0, max));
  return chunks;
}

function fallbackCourse(text, title) {
  const chunks = splitIntoChunks(text, 1250).slice(0, 60);
  const slides = chunks.map((chunk, i) => ({
    title: i === 0 ? `مقدمه: ${title}` : `بخش آموزشی ${i + 1}`,
    subtitle: 'بر پایه متن استخراج‌شده از فایل',
    body: chunk,
    bullets: chunk.split(/[.!؟\n]+/).map(x => x.trim()).filter(x => x.length > 24).slice(0, 5),
    visual: i % 3 === 0 ? 'concept' : i % 3 === 1 ? 'steps' : 'cycle',
    visualData: { labels: ['مفهوم اصلی', 'جزئیات', 'کاربرد'] }
  }));
  const questions = slides.slice(0, Math.min(10, slides.length)).map((s, i) => ({
    question: `کدام گزینه با محتوای اسلاید «${s.title}» ارتباط مستقیم‌تری دارد؟`,
    options: [s.bullets?.[0] || s.body.slice(0, 90), 'این موضوع در متن فایل مطرح نشده است', 'هیچ ارتباطی با درس ندارد', 'همه گزینه‌ها نادرست هستند'],
    answer: 0,
    explanation: 'گزینه اول از محتوای همین بخش استخراج شده است. برای آزمون مفهومی و دقیق‌تر، اتصال هوش مصنوعی را فعال کنید.'
  }));
  return { slides, chapters: [{ title: 'محتوای استخراج‌شده', slideStart: 0, slideEnd: Math.max(0, slides.length - 1), quiz: questions }] };
}

function cleanCourse(data, fallback) {
  const rawSlides = Array.isArray(data?.slides) ? data.slides : [];
  const slides = rawSlides.map((s, i) => ({
    title: String(s.title || `اسلاید ${i + 1}`).slice(0, 180),
    subtitle: String(s.subtitle || '').slice(0, 220),
    body: String(s.body || '').slice(0, 7000),
    bullets: Array.isArray(s.bullets) ? s.bullets.map(x => String(x).slice(0, 500)).slice(0, 7) : [],
    visual: ['concept', 'steps', 'cycle', 'comparison', 'timeline', 'quote'].includes(s.visual) ? s.visual : 'concept',
    visualData: s.visualData && typeof s.visualData === 'object' ? { labels: Array.isArray(s.visualData.labels) ? s.visualData.labels.map(String).slice(0, 5) : [], values: Array.isArray(s.visualData.values) ? s.visualData.values.map(v => Math.max(5, Math.min(100, Number(v) || 0))).slice(0, 5) : [] } : { labels: [], values: [] }
  }));
  if (!slides.length) return fallback;
  const rawChapters = Array.isArray(data?.chapters) ? data.chapters : [];
  const chapters = rawChapters.map((c, i) => {
    const start = Math.max(0, Math.min(slides.length - 1, Number(c.slideStart) || 0));
    const end = Math.max(start, Math.min(slides.length - 1, Number(c.slideEnd) || start));
    const quiz = Array.isArray(c.quiz) ? c.quiz.map(q => ({
      question: String(q.question || 'کدام گزینه درست است؟'),
      options: Array.isArray(q.options) ? q.options.map(String).slice(0, 4) : [],
      answer: Math.max(0, Math.min(3, Number(q.answer) || 0)),
      explanation: String(q.explanation || '')
    })).filter(q => q.options.length === 4) : [];
    return { title: String(c.title || `فصل ${i + 1}`), slideStart: start, slideEnd: end, quiz };
  }).filter(c => c.quiz.length);
  return { slides, chapters: chapters.length ? chapters : fallback.chapters };
}

function buildPrompt(text, title) {
  return `متن زیر منبع یک دوره آموزشی فارسی است. آن را به یک درس اسلایدی باکیفیت تبدیل کن. خلاصه‌سازی افراطی ممنوع است: تعریف‌ها، فرمول‌ها، مراحل، مثال‌ها، استثناها و نکات مهم را حفظ کن. تعداد اسلایدها را متناسب با حجم متن تعیین کن (حداقل 8 اسلاید اگر محتوا اجازه می‌دهد؛ حداکثر 45). فصل‌بندی واقعی انجام بده. هر اسلاید title, subtitle, body مفصل و bullets داشته باشد. برای هر اسلاید visual را یکی از concept, steps, cycle, comparison, timeline, quote انتخاب کن و visualData.labels را با 2 تا 5 برچسب کوتاه و مرتبط پر کن و اگر برای نمایش روند یا مقایسه مناسب است visualData.values را با 2 تا 5 عدد بین 5 تا 100 پر کن. برای هر فصل 8 تا 12 سؤال چهارگزینه‌ای مفهومی بساز که فقط از متن منبع پاسخ داده شوند؛ answer شماره گزینه صحیح از 0 تا 3 است و explanation دلیل پاسخ را توضیح دهد. هیچ اطلاعاتی از خودت به‌عنوان واقعیت اضافه نکن. فقط JSON معتبر با این ساختار بده: {"slides":[{"title":"","subtitle":"","body":"","bullets":[""],"visual":"concept","visualData":{"labels":[""],"values":[35,65,85]}}],"chapters":[{"title":"","slideStart":0,"slideEnd":2,"quiz":[{"question":"","options":["","","",""],"answer":0,"explanation":""}]}]}. عنوان فایل: ${title}\nمتن منبع:\n${text.slice(0, 85000)}`;
}

async function generateWithGemini(prompt, visualPages) {
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const parts = [{ text: `${prompt}\n\nخروجی را فقط به شکل JSON معتبر و بدون Markdown برگردان.` }];
  for (const page of visualPages.slice(0, 4)) {
    const match = typeof page === 'string' ? page.match(/^data:(image\/[\w.+-]+);base64,(.+)$/) : null;
    if (match) parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const response = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: 0.25, responseMimeType: 'application/json' } })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload?.error?.message || `Gemini HTTP ${response.status}`);
    error.status = response.status;
    error.provider = 'gemini';
    error.code = payload?.error?.status;
    throw error;
  }
  const content = payload.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '{}';
  return { data: JSON.parse(content), model };
}

async function createLesson(text, title, visualPages = []) {
  const fallback = fallbackCourse(text, title);
  if (!process.env.GEMINI_API_KEY) {
    const error = new Error('کلید GEMINI_API_KEY در فایل .env تنظیم نشده است.');
    error.status = 503; error.provider = 'gemini'; error.code = 'missing_api_key'; throw error;
  }
  const prompt = buildPrompt(text, title);
  const result = await generateWithGemini(prompt, visualPages);
  const cleaned = cleanCourse(result.data, fallback);
  return { ...cleaned, aiUsed: true, provider: 'gemini', model: result.model };
}

async function extractFile(file) {
  const name = file.originalname || 'فایل آموزشی';
  const ext = path.extname(name).toLowerCase();
  let extracted = ''; let embeddedImages = [];
  if (ext === '.pdf' || file.mimetype === 'application/pdf') {
    const result = await pdf(file.buffer); extracted = result.text || '';
  } else if (ext === '.docx' || file.mimetype.includes('wordprocessingml')) {
    const result = await mammoth.extractRawText({ buffer: file.buffer }); extracted = result.value || '';
    await mammoth.convertToHtml({ buffer: file.buffer }, { convertImage: mammoth.images.imgElement(async image => { const base64 = await image.read('base64'); const dataUrl = `data:${image.contentType};base64,${base64}`; if (embeddedImages.length < 4) embeddedImages.push(dataUrl); return { src: dataUrl }; }) });
  } else {
    const error = new Error('فقط فایل PDF و DOCX پشتیبانی می‌شود.'); error.status = 415; throw error;
  }
  return { extracted: extracted.replace(/\s{3,}/g, '\n\n').trim(), title: name.replace(/\.[^.]+$/, ''), embeddedImages };
}

app.get('/api/health', (_req, res) => res.json({ ok: true, aiEnabled: Boolean(process.env.GEMINI_API_KEY), provider: 'gemini', model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite', configured: Boolean(process.env.GEMINI_API_KEY), maxFileMb: maxMb }));
app.post('/api/generate', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'فایلی دریافت نشد.' });
    const { extracted, title, embeddedImages = [] } = await extractFile(req.file);
    if (extracted.length < 80) return res.status(422).json({ error: 'متن قابل‌استخراج کافی نیست. احتمالاً PDF اسکن‌شده است؛ OCR را فعال می‌کنیم.' , needsOcr: true });
    let visualPages = [...embeddedImages];
    try { visualPages = visualPages.concat(JSON.parse(req.body?.visualPages || '[]')); } catch {}
    const lesson = await createLesson(extracted, title, visualPages);
    res.json({ title, ...lesson, extractedCharacters: extracted.length, extractedText: extracted, chapters: lesson.chapters });
  } catch (e) { console.error(e); res.status(e.status || 500).json({ error: e.message || 'پردازش فایل با خطا مواجه شد.', provider: e.provider, code: e.code }); }
});

app.post('/api/generate-from-text', async (req, res) => {
  try {
    const text = String(req.body?.text || '').trim();
    const title = String(req.body?.title || 'درس جدید').slice(0, 180);
    if (text.length < 80) return res.status(400).json({ error: 'متن OCR شده کافی نیست.' });
    if (text.length > 85000) return res.status(413).json({ error: 'متن استخراج‌شده بیش از حد طولانی است. فایل را به چند بخش تقسیم کنید.' });
    const visuals = Array.isArray(req.body?.visualPages) ? req.body.visualPages : [];
    const lesson = await createLesson(text, title, visuals);
    res.json({ title, ...lesson, extractedCharacters: text.length, extractedText: text });
  } catch (e) { console.error(e); res.status(e.status || 500).json({ error: e.message || 'ساخت درس ناموفق بود.', provider: e.provider, code: e.code }); }
});

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `حجم فایل بیشتر از ${maxMb} مگابایت است.` });
  console.error(err); res.status(500).json({ error: 'خطای داخلی سرور.' });
});

// Vercel imports this Express app as a serverless function.
// Keep the local development server available for "npm run dev".
if (process.env.VERCEL !== '1') {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const dist = path.resolve(__dirname, '../dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist));
    app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  app.listen(port, () => console.log(`LearnSlide API running on http://localhost:${port}`));
}

export default app;
