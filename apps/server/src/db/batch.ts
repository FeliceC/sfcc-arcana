/** Rows per multi-row INSERT: far below Postgres' 65,535 parameters, large enough that 300k rows take seconds. */
export const INSERT_BATCH = 500;

export function* batches<T>(rows: T[], size = INSERT_BATCH): Generator<T[]> {
  for (let start = 0; start < rows.length; start += size) yield rows.slice(start, start + size);
}
