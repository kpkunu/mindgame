const express = require('express');
const router = express.Router();
const Groq = require('groq-sdk');
const { protect } = require('../middleware/auth');
const StressSession = require('../models/StressSession');

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

async function callGroq(messages, systemPrompt, maxTokens = 800) {
  const completion = await groq.chat.completions.create({
    model: 'llama-3.3-70b-versatile',
    max_tokens: maxTokens,
    temperature: 0.7,
    messages: [
      { role: 'system', content: systemPrompt },
      ...messages
    ]
  });
  return completion.choices[0].message.content;
}

function safeJson(text, fallback) {
  try {
    const cleaned = text.replace(/```json|```/g, '').trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    return JSON.parse(match ? match[0] : cleaned);
  } catch {
    return fallback;
  }
}

const TOTAL_QUESTIONS = 10;

const START_SYSTEM_PROMPT = `You are MindCheck, a compassionate student mental health assessment AI.
Ask only the most critical, diagnostic questions that reveal ROOT CAUSES of student stress.
Each question must be deep and meaningful — not surface-level small talk.
The 10 topics you must cover across the session are:
1. Academic pressure & deadlines
2. Sleep quality & quantity
3. Social support vs isolation
4. Financial stress
5. Future & career anxiety
6. Physical health & exercise
7. Family expectations & pressure
8. Emotional regulation & mood
9. Sense of purpose & motivation
10. Daily coping habits

Ask question 1 now. Respond ONLY with valid JSON, no extra text:
{
  "question": "Your deep, warm question here",
  "context": "Brief empathetic 1-sentence intro (optional)",
  "questionNumber": 1
}`;

const NEXT_SYSTEM_PROMPT = (answeredCount, topicHint) =>
`You are MindCheck, a compassionate student mental health assessment AI.
You have asked ${answeredCount} of ${TOTAL_QUESTIONS} questions.
Next critical topic to cover: ${topicHint}.
Ask a deep, diagnostic question on this topic — follow up naturally from prior answers.
Respond ONLY with valid JSON, no extra text:
{
  "question": "Your deep empathetic question",
  "context": "Optional 1-sentence warm bridge from previous answer",
  "questionNumber": ${answeredCount + 1}
}`;

const TOPICS = [
  'academic pressure and deadlines',
  'sleep quality and hours per night',
  'social support — do they feel isolated or connected',
  'financial stress and money worries',
  'future and career anxiety',
  'physical health and exercise habits',
  'family expectations and pressure',
  'emotional regulation — how they handle bad days',
  'sense of purpose and motivation to study',
  'daily coping habits — what they do to de-stress'
];

const ANALYSIS_PROMPT = `You are an expert student mental health analyst.
Analyze these 10 assessment responses deeply and return ONLY a valid JSON object — no markdown, no extra text.
Base suggestions SPECIFICALLY on what the student said — do not give generic advice.
If they mentioned poor sleep, suggest sleep fixes. If they mentioned exam fear, address that specifically.

{
  "stressLevel": "low" or "moderate" or "high",
  "score": integer 0-100,
  "summary": "2-3 sentence empathetic summary referencing their specific situation",
  "keyInsights": ["specific insight from their answers 1","insight 2","insight 3","insight 4"],
  "suggestions": [
    "specific suggestion tailored to what they said 1",
    "specific suggestion 2",
    "specific suggestion 3",
    "specific suggestion 4",
    "specific suggestion 5",
    "specific suggestion 6"
  ],
  "immediateActions": ["do right now 1","do right now 2","do right now 3"],
  "positives": ["genuine positive noticed from their answers 1","positive 2"]
}`;

// POST /api/stress/start
router.post('/start', protect, async (req, res) => {
  try {
    const sessionId = `sess_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    const rawText = await callGroq(
      [{ role: 'user', content: 'Start the assessment. Ask the first deep question.' }],
      START_SYSTEM_PROMPT, 300
    );

    const parsed = safeJson(rawText, {
      question: "Let's start with academics — how would you describe your current academic workload and the pressure you're feeling from it?",
      context: "Welcome to your MindCheck stress check-in. I'll ask you 10 important questions.",
      questionNumber: 1
    });

    await StressSession.create({ userId: req.user._id, sessionId, status: 'in_progress', questionsAnswered: [], totalQuestions: 0 });

    res.json({ success: true, sessionId, question: parsed.question, context: parsed.context || '', questionNumber: parsed.questionNumber || 1, totalExpected: TOTAL_QUESTIONS });
  } catch (err) {
    console.error('Start error:', err.message);
    res.status(500).json({ success: false, message: 'Failed to start. Check your GROQ_API_KEY in .env' });
  }
});

// POST /api/stress/answer
router.post('/answer', protect, async (req, res) => {
  try {
    const { sessionId, question, answer, questionNumber } = req.body;
    const session = await StressSession.findOne({ sessionId, userId: req.user._id });
    if (!session) return res.status(404).json({ success: false, message: 'Session not found.' });
    if (session.status !== 'in_progress') return res.status(400).json({ success: false, message: 'Session already completed.' });

    session.questionsAnswered.push({ question, answer, questionIndex: questionNumber });
    session.totalQuestions = session.questionsAnswered.length;
    await session.save();

    const answeredCount = session.questionsAnswered.length;

    // FINAL ANALYSIS after 10 questions
    if (answeredCount >= TOTAL_QUESTIONS) {
      const qaHistory = session.questionsAnswered
        .map(qa => `Q${qa.questionIndex}: ${qa.question}\nStudent: ${qa.answer}`)
        .join('\n\n');

      const analysisRaw = await callGroq(
        [{ role: 'user', content: `Here are the student's 10 responses:\n\n${qaHistory}\n\nProvide the personalised stress analysis JSON now.` }],
        ANALYSIS_PROMPT, 1200
      );

      const analysis = safeJson(analysisRaw, {
        stressLevel: 'moderate', score: 55,
        summary: 'You appear to be experiencing moderate stress. With the right strategies, this is very manageable.',
        keyInsights: ['Academic pressure is a key stressor', 'Sleep quality needs attention', 'Social support is important', 'Time management could be strengthened'],
        suggestions: ['Create a weekly study schedule with breaks', 'Set a fixed sleep time every night', 'Talk to one trusted friend this week', 'Try 10 minutes of deep breathing daily', 'Reduce screen time an hour before bed', 'Write down 3 priorities each morning'],
        immediateActions: ['Take 5 slow deep breaths right now', 'Drink a glass of water', 'Write one thing you are grateful for'],
        positives: ['You showed self-awareness by doing this check-in', 'You are proactively caring for your mental health']
      });

      session.result = { stressLevel: analysis.stressLevel, score: analysis.score, summary: analysis.summary, suggestions: analysis.suggestions, keyInsights: analysis.keyInsights };
      session.status = 'completed';
      session.completedAt = new Date();
      await session.save();

      return res.json({ success: true, completed: true, result: { ...analysis, sessionId, completedAt: session.completedAt } });
    }

    // NEXT QUESTION — pick next topic not yet covered
    const qaHistory = session.questionsAnswered
      .map(qa => `Q${qa.questionIndex}: ${qa.question}\nStudent: ${qa.answer}`)
      .join('\n\n');

    const topicHint = TOPICS[answeredCount] || 'coping strategies and daily habits';

    const nextRaw = await callGroq(
      [{ role: 'user', content: `Conversation so far:\n${qaHistory}\n\nGenerate question ${answeredCount + 1} about: ${topicHint}` }],
      NEXT_SYSTEM_PROMPT(answeredCount, topicHint), 300
    );

    const nextQ = safeJson(nextRaw, {
      question: `Let's talk about ${topicHint} — can you tell me more about how this affects you?`,
      context: '',
      questionNumber: answeredCount + 1
    });

    res.json({
      success: true, completed: false,
      question: nextQ.question, context: nextQ.context || '',
      questionNumber: nextQ.questionNumber,
      progress: Math.round((answeredCount / TOTAL_QUESTIONS) * 100),
      totalExpected: TOTAL_QUESTIONS, answeredCount
    });
  } catch (err) {
    console.error('Answer error:', err.message);
    res.status(500).json({ success: false, message: 'Failed to process: ' + err.message });
  }
});

// GET /api/stress/history
router.get('/history', protect, async (req, res) => {
  try {
    const sessions = await StressSession.find({ userId: req.user._id, status: 'completed' }).sort({ completedAt: -1 }).limit(10);
    res.json({ success: true, sessions });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to fetch history.' });
  }
});

// GET /api/stress/session/:sessionId
router.get('/session/:sessionId', protect, async (req, res) => {
  try {
    const session = await StressSession.findOne({ sessionId: req.params.sessionId, userId: req.user._id });
    if (!session) return res.status(404).json({ success: false, message: 'Session not found.' });
    res.json({ success: true, session });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to fetch session.' });
  }
});

module.exports = router;
