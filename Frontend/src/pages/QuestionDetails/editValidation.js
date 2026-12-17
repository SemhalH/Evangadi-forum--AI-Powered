// The rules the server already applies when a question or an answer is edited,
// checked in the browser first so the message appears next to the field
// instead of after a failed request. Same limits as PostQuestion and the API.

export const QUESTION_TITLE_MIN = 5;
export const QUESTION_TITLE_MAX = 255;
export const QUESTION_CONTENT_MIN = 10;
export const ANSWER_MIN_LENGTH = 20;

/** { title?, content? } messages; an empty object means the edit is valid. */
export function validateQuestionEdit({ title = "", content = "" }) {
  const errors = {};
  const trimmedTitle = title.trim();
  const trimmedContent = content.trim();

  if (!trimmedTitle) {
    errors.title = "Question title is required.";
  } else if (trimmedTitle.length < QUESTION_TITLE_MIN) {
    errors.title = `Question title must be at least ${QUESTION_TITLE_MIN} characters.`;
  } else if (trimmedTitle.length > QUESTION_TITLE_MAX) {
    errors.title = `Question title must be at most ${QUESTION_TITLE_MAX} characters.`;
  }

  if (!trimmedContent) {
    errors.content = "Question content is required.";
  } else if (trimmedContent.length < QUESTION_CONTENT_MIN) {
    errors.content = `Question content must be at least ${QUESTION_CONTENT_MIN} characters.`;
  }

  return errors;
}

/** The message for an invalid edited answer, or "" when it may be saved. */
export function validateAnswerEdit(content = "") {
  const trimmed = content.trim();
  if (!trimmed) return "Answer content is required.";
  if (trimmed.length < ANSWER_MIN_LENGTH) {
    return `Answer content must be at least ${ANSWER_MIN_LENGTH} characters.`;
  }
  return "";
}
