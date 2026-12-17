// Pure helpers for ActionDialog: field defaults, validation and the values
// handed back to the caller. Kept free of React so they can be unit-tested.
//
// A field looks like:
//   { name, label, type: "textarea" | "text" | "number" | "select",
//     required, defaultValue, placeholder, hint, maxLength,
//     min, max (number), options: [{ value, label }] (select),
//     confirmPhrase (text: the value must match exactly) }

export function initialValues(fields = []) {
  const values = {};
  for (const field of fields) {
    values[field.name] =
      field.defaultValue === undefined || field.defaultValue === null
        ? ""
        : String(field.defaultValue);
  }
  return values;
}

export function validateField(field, rawValue) {
  const value = String(rawValue ?? "");
  const trimmed = value.trim();
  const label = field.label || field.name;

  if (field.confirmPhrase !== undefined) {
    if (value.trim() !== field.confirmPhrase) {
      return `Type ${field.confirmPhrase} exactly to confirm.`;
    }
    return "";
  }

  if (!trimmed) {
    return field.required ? `${label} is required.` : "";
  }

  if (field.type === "number") {
    if (!/^-?\d+$/.test(trimmed)) return `${label} must be a whole number.`;
    const number = Number(trimmed);
    if (field.min !== undefined && number < field.min) {
      return `${label} must be between ${field.min} and ${field.max ?? number}.`;
    }
    if (field.max !== undefined && number > field.max) {
      return `${label} must be between ${field.min ?? number} and ${field.max}.`;
    }
  }

  if (field.type === "select" && Array.isArray(field.options)) {
    const allowed = field.options.map((option) => String(option.value));
    if (!allowed.includes(trimmed))
      return `Choose a valid ${label.toLowerCase()}.`;
  }

  if (field.maxLength && trimmed.length > field.maxLength) {
    return `${label} must be ${field.maxLength} characters or fewer.`;
  }

  return "";
}

export function validateValues(fields = [], values = {}) {
  const errors = {};
  for (const field of fields) {
    const message = validateField(field, values[field.name]);
    if (message) errors[field.name] = message;
  }
  return errors;
}

// Trimmed values, numbers as numbers, and empty optional fields left out,
// so callers can pass them straight to the existing API helpers.
export function cleanValues(fields = [], values = {}) {
  const cleaned = {};
  for (const field of fields) {
    const trimmed = String(values[field.name] ?? "").trim();
    if (!trimmed) continue;
    cleaned[field.name] = field.type === "number" ? Number(trimmed) : trimmed;
  }
  return cleaned;
}
