/** The parts of a preference definition that decide which values it takes. */
export interface ValueTarget { attributeId: string; valueType: string; enumValues: unknown; isSecret: boolean }

interface TypeRule {
  expected: string;
  accepts: (value: unknown) => boolean;
  /** For enum types: the items that must be among the definition's values. */
  enumItems?: (value: unknown) => unknown[];
}

const isText = (value: unknown) => typeof value === "string";
const isBoolean = (value: unknown) => typeof value === "boolean";
const isWholeNumber = (value: unknown) => Number.isInteger(value);
const isNumber = (value: unknown) => typeof value === "number" && Number.isFinite(value);
// The import keeps money and set-of-number items as the text of the XML, the editor sends numbers: both are valid.
const isWholeNumberOrItsText = (value: unknown) => isWholeNumber(value) || (typeof value === "string" && /^-?\d+$/.test(value.trim()));
const isNumberOrItsText = (value: unknown) => isNumber(value) || (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)));
const listOf = (accepts: (item: unknown) => boolean) => (value: unknown) => Array.isArray(value) && value.every(accepts);
const asList = (value: unknown) => (Array.isArray(value) ? value : [value]);

const TEXT_RULE: TypeRule = { expected: "text", accepts: isText };
const NUMBER_RULE: TypeRule = { expected: "a number", accepts: isNumber };

/** The SFCC value types, as the import names them (set-of-int becomes set_of_int). Any other type is not checked. */
const RULES = new Map<string, TypeRule>([
  ["string", TEXT_RULE], ["text", TEXT_RULE], ["html", TEXT_RULE], ["password", TEXT_RULE], ["email", TEXT_RULE], ["image", TEXT_RULE],
  ["date", { expected: "a date as text", accepts: isText }],
  ["datetime", { expected: "a date and time as text", accepts: isText }],
  ["boolean", { expected: "true or false", accepts: isBoolean }],
  ["int", { expected: "an integer", accepts: isWholeNumber }],
  ["double", NUMBER_RULE], ["quantity", NUMBER_RULE],
  ["money", { expected: "a number", accepts: isNumberOrItsText }],
  ["enum_of_string", { expected: "text", accepts: isText, enumItems: asList }],
  ["enum_of_int", { expected: "an integer", accepts: isWholeNumber, enumItems: asList }],
  ["enum_of_string_multi", { expected: "a list of texts", accepts: (value) => isText(value) || listOf(isText)(value), enumItems: asList }],
  ["set_of_string", { expected: "a list of texts", accepts: listOf(isText) }],
  ["set_of_int", { expected: "a list of integers", accepts: listOf(isWholeNumberOrItsText) }],
  ["set_of_double", { expected: "a list of numbers", accepts: listOf(isNumberOrItsText) }],
]);

const MAX_LISTED_ENUM_VALUES = 10;

function enumValuesOf(target: ValueTarget): string[] | null {
  const values = target.enumValues;
  return Array.isArray(values) && values.length && values.every(isText) ? values as string[] : null;
}

function describeEnum(enumValues: string[]): string {
  const listed = enumValues.slice(0, MAX_LISTED_ENUM_VALUES).join(", ");
  return `one of ${listed}${enumValues.length > MAX_LISTED_ENUM_VALUES ? ", …" : ""}`;
}

/**
 * Why a value does not fit its preference ("maxItems expects an integer"), or null when it does. Null always fits: it
 * clears the value. A type the server does not know is accepted as it is. The message never repeats the value.
 */
export function valueProblem(target: ValueTarget, value: unknown): string | null {
  if (value === null) return null;
  const rule = target.isSecret ? TEXT_RULE : RULES.get(target.valueType);
  if (!rule) return null;
  if (!rule.accepts(value)) return `${target.attributeId} expects ${rule.expected}`;
  const enumValues = enumValuesOf(target);
  if (!rule.enumItems || !enumValues) return null;
  // An empty choice is how the editor and the import leave an enum unset.
  const outside = rule.enumItems(value).some((item) => item !== "" && !enumValues.includes(String(item)));
  return outside ? `${target.attributeId} expects ${describeEnum(enumValues)}` : null;
}

const MAX_LISTED_PROBLEMS = 5;

/** One message for many invalid values: the first few, then how many more. */
export function invalidValuesMessage(problems: string[]): string {
  const more = problems.length - MAX_LISTED_PROBLEMS;
  return `Invalid values, nothing was saved: ${problems.slice(0, MAX_LISTED_PROBLEMS).join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
}
