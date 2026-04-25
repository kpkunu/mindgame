const mongoose = require('mongoose');

const questionAnswerSchema = new mongoose.Schema({
  question: String,
  answer: String,
  questionIndex: Number
}, { _id: false });

const stressSessionSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  sessionId: {
    type: String,
    required: true,
    unique: true
  },
  status: {
    type: String,
    enum: ['in_progress', 'completed', 'abandoned'],
    default: 'in_progress'
  },
  questionsAnswered: [questionAnswerSchema],
  totalQuestions: {
    type: Number,
    default: 0
  },
  result: {
    stressLevel: {
      type: String,
      enum: ['low', 'moderate', 'high', null],
      default: null
    },
    score: {
      type: Number,
      default: null
    },
    summary: String,
    suggestions: [String],
    keyInsights: [String],
    reportHtml: String
  },
  startedAt: {
    type: Date,
    default: Date.now
  },
  completedAt: Date
});

stressSessionSchema.index({ userId: 1, startedAt: -1 });

module.exports = mongoose.model('StressSession', stressSessionSchema);
