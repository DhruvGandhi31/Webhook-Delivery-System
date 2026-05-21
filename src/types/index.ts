export type EventStatus = "queued" | "delivering" | "delivered" | "failed" | "dead_lettered";
export type AttemptStatus = "success" | "failed" | "timeout";

export interface Event {
  id: string;
  tenant_id: string;
  type: string;
  payload: Record<string, unknown>;
  idempotency_key: string | null;
  status: EventStatus;
  created_at: Date;
}

export interface Subscription {
  id: string;
  tenant_id: string;
  url: string;
  secret_encrypted: Buffer;
  event_types: string[];
  active: boolean;
  created_at: Date;
}

export interface DeliveryAttempt {
  id: string;
  tenant_id: string;
  event_id: string;
  subscription_id: string;
  attempt_number: number;
  status: AttemptStatus;
  http_status: number | null;
  response_body: string | null;
  attempted_at: Date;
  next_retry_at: Date | null;
}

export interface DeadLetterEntry {
  id: string;
  tenant_id: string;
  event_id: string;
  subscription_id: string;
  failure_reason: string;
  final_attempt_at: Date;
  moved_at: Date;
}

export interface DeliveryJobData {
  event_id: string;
  subscription_id: string;
  attempt_number: number;
  tenant_id: string;
}
