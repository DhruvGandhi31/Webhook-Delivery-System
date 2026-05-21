import { QueryResult, QueryResultRow } from "pg";

// Minimal structural interface satisfied by both `Pool` and `PoolClient`.
export interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}
