// Server rules the browser cannot express with attributes alone. They are set as
// the field's validity, so the browser shows them beside the field and does not
// submit the form. A copy of business-central-portal/lib/form-rules.ts.

type Field = HTMLInputElement | HTMLTextAreaElement;

export type FieldState = {
  type: string;
  value: string;
  required: boolean;
  minLength: number;
  /** Value of the date field this one may not be before. */
  notBefore?: string;
  /** Value of the choice that says whether this number is a percentage. */
  percentOf?: string;
  /** Values other records already use, as written by takenValues. */
  taken?: string;
};

export function fieldProblem(field: FieldState): string {
  const { type, value } = field;
  if (field.required && value !== "" && value.trim() === "") return "Enter more than spaces.";
  // The server stores a password hash that reads at most 72 bytes.
  if (type === "password" && field.minLength > 0 && new TextEncoder().encode(value).length > 72)
    return "The password is too long (72 bytes at most).";
  if (value && field.notBefore && value < field.notBefore)
    return "This date cannot be before the start date.";
  if (field.percentOf === "PERCENTAGE" && Number(value) > 100)
    return "A percentage cannot be more than 100.";
  if (field.taken && (JSON.parse(field.taken) as string[]).includes(value.trim().toLowerCase()))
    return "This is already in use.";
  return "";
}

/** The data-taken attribute of a field whose value must be unique, ignoring case. */
export function takenValues<T extends { id?: string }>(
  records: T[] | undefined,
  value: (record: T) => string | null | undefined,
  editedId?: string,
) {
  return JSON.stringify(
    (records ?? [])
      .filter((record) => !editedId || record.id !== editedId)
      .map((record) => value(record)?.trim().toLowerCase())
      .filter(Boolean),
  );
}

function otherValue(field: Field, name: string | undefined) {
  if (!name) return undefined;
  const other = field.form?.elements.namedItem(name);
  return other && "value" in other ? String(other.value) : undefined;
}

function check(field: Field) {
  field.setCustomValidity(
    fieldProblem({
      type: field.type,
      value: field.value,
      required: field.required,
      minLength: field.minLength,
      notBefore: otherValue(field, field.dataset.notBefore),
      percentOf: otherValue(field, field.dataset.percentOf),
      taken: field.dataset.taken,
    }),
  );
}

/** Checks a form's fields whenever one changes and before it is submitted. */
export function watchFormRules(root: Document) {
  const checkForm = (event: Event) => {
    const target = event.target as HTMLElement | null;
    const form = target?.closest?.("form");
    form?.querySelectorAll<Field>("input, textarea").forEach(check);
  };
  const events = ["input", "change", "click", "keydown"];
  events.forEach((name) => root.addEventListener(name, checkForm, true));
  return () => events.forEach((name) => root.removeEventListener(name, checkForm, true));
}
