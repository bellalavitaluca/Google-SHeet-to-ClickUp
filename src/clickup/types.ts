/** The slice of the ClickUp v2 API surface this service relies on. */

export interface ClickUpUser {
  id: number;
  username?: string;
  email?: string;
  color?: string;
  profilePicture?: string;
}

export interface ClickUpStatus {
  id?: string;
  status: string;
  type?: string;
  orderindex?: number;
  color?: string;
}

export interface ClickUpTag {
  name: string;
  tag_fg?: string;
  tag_bg?: string;
}

export interface ClickUpPriority {
  id: string | number;
  priority: string;
}

/** Every custom field type ClickUp can return. */
export type CustomFieldType =
  | 'text'
  | 'short_text'
  | 'url'
  | 'email'
  | 'phone'
  | 'number'
  | 'currency'
  | 'checkbox'
  | 'date'
  | 'drop_down'
  | 'labels'
  | 'users'
  | 'tasks'
  | 'emoji'
  | 'location'
  | 'attachment'
  | 'formula'
  | 'rollup'
  | 'manual_progress'
  | 'automatic_progress';

export interface CustomFieldOption {
  id: string;
  name?: string;
  label?: string;
  orderindex?: number;
  color?: string;
}

export interface CustomFieldTypeConfig {
  options?: CustomFieldOption[];
  precision?: number;
  currency_type?: string;
  [key: string]: unknown;
}

export interface ClickUpCustomFieldDefinition {
  id: string;
  name: string;
  type: CustomFieldType;
  type_config?: CustomFieldTypeConfig;
  required?: boolean;
}

export interface ClickUpCustomFieldValue extends ClickUpCustomFieldDefinition {
  value?: unknown;
}

export interface ClickUpTask {
  id: string;
  custom_id?: string | null;
  name: string;
  text_content?: string;
  description?: string;
  status?: ClickUpStatus;
  date_created?: string;
  date_updated?: string;
  date_closed?: string | null;
  creator?: ClickUpUser;
  assignees?: ClickUpUser[];
  tags?: ClickUpTag[];
  parent?: string | null;
  priority?: ClickUpPriority | null;
  due_date?: string | null;
  start_date?: string | null;
  time_estimate?: number | string | null;
  time_spent?: number | string | null;
  custom_fields?: ClickUpCustomFieldValue[];
  list?: { id: string; name?: string };
  folder?: { id: string; name?: string };
  space?: { id: string; name?: string };
  url?: string;
}

export interface ClickUpList {
  id: string;
  name: string;
  task_count?: number;
  statuses?: ClickUpStatus[];
  folder?: { id: string; name?: string };
  space?: { id: string; name?: string };
}

export interface ClickUpSpace {
  id: string;
  name: string;
}

export interface ClickUpFolder {
  id: string;
  name: string;
  lists?: ClickUpList[];
}

export interface ClickUpView {
  id: string;
  name: string;
  type?: string;
}

export interface ClickUpTeam {
  id: string;
  name: string;
  members?: Array<{ user: ClickUpUser }>;
}

export interface ClickUpComment {
  id: string;
  comment_text?: string;
  user?: ClickUpUser;
  date?: string;
}

export interface ClickUpTimeEntry {
  id: string;
  task?: { id: string; name?: string };
  user?: ClickUpUser;
  billable?: boolean;
  start?: string;
  end?: string;
  duration?: string | number;
  description?: string;
  tags?: ClickUpTag[];
  task_location?: { list_name?: string; space_name?: string; folder_name?: string };
}

/** Payload ClickUp posts to a webhook endpoint. */
export interface ClickUpWebhookEvent {
  event: string;
  task_id?: string;
  webhook_id?: string;
  history_items?: unknown[];
}

/** Body accepted by PUT /task/{id}. */
export interface TaskUpdatePayload {
  name?: string;
  description?: string;
  status?: string;
  priority?: number | null;
  due_date?: number | null;
  due_date_time?: boolean;
  start_date?: number | null;
  start_date_time?: boolean;
  time_estimate?: number | null;
  assignees?: { add: number[]; rem: number[] } | number[];
  archived?: boolean;
}

/** Body accepted by POST /task/{id}/field/{fieldId}. */
export interface CustomFieldWrite {
  value: unknown;
  value_options?: { time?: boolean };
}
