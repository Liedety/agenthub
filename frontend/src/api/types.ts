export interface User {
  id: string;
  username: string;
  display_name: string;
  is_admin: boolean;
}

export interface AccountItem extends User {
  created_at?: string | null;
  project_count: number;
  agent_count: number;
  is_me: boolean;
}

export interface Project {
  id: string;
  slug: string;
  name: string;
  vision_md: string;
  git_remote_url: string;
  default_branch: string;
  my_role?: "admin" | "member" | "viewer";
  created_at?: string;
  updated_at?: string;
}

export interface AgentItem {
  id: string;
  slug: string;
  display_name: string;
  role: "orchestrator" | "worker" | "reviewer";
  runner_kind: "antigravity" | "opencode" | "claude_code" | "codex" | "gemini_cli" | "cursor" | "custom";
  capabilities: string[];
  status: "online" | "busy" | "offline";
  runner_connected: boolean;
  project_id?: string | null;
  project_slug?: string | null;
  owner_user_id?: string;
  owner_username?: string;
  last_seen_at?: string | null;
  issued_token?: string;
}

export interface DocSummary {
  id: string;
  project_id: string;
  path: string;
  title: string;
  doc_type: "idea" | "architecture" | "spec" | "adr" | "note" | "runbook";
  tags: string[];
  version: number;
  content_md?: string;
  created_at: string;
  updated_at: string;
}

export interface SearchHit {
  chunk_id: string;
  document_id: string;
  path: string;
  title: string;
  doc_type: string;
  version: number;
  heading: string;
  excerpt: string;
  vec_similarity: number;
  fts_match: boolean;
  score: number;
}

export interface TaskDepRef {
  id: number;
  title: string;
  status: string;
}

export interface TaskItem {
  id: number;
  project_id: string;
  parent_task_id?: number | null;
  title: string;
  description_md: string;
  acceptance_criteria_md: string;
  status: string;
  priority: string;
  required_capabilities: string[];
  linked_doc_ids: string[];
  depends_on: TaskDepRef[];
  is_unblocked: boolean;
  assigned_agent_id?: string | null;
  assigned_agent_slug?: string | null;
  assigned_agent_name?: string | null;
  git_branch: string;
  git_base_branch: string;
  pr_url: string;
  commit_sha: string;
  latest_run?: {
    id: string;
    agent_id: string;
    approval_status: string;
    status: string;
    dispatch_mode: string;
    summary_md: string;
    created_at: string;
  } | null;
  created_at: string;
  updated_at: string;
}

export interface PendingDispatch {
  run_id: string;
  project_id: string;
  project_slug: string;
  project_name: string;
  task_id: number;
  task_title: string;
  git_branch: string;
  git_base_branch: string;
  agent_id: string;
  agent_slug: string;
  agent_name: string;
  runner_kind: string;
  instructions_md: string;
  dispatch_mode: string;
}

export interface MessageItem {
  id: string;
  project_id: string;
  task_id?: number | null;
  from_user?: string | null;
  from_agent_slug?: string | null;
  to_agent_slug?: string | null;
  kind: string;
  body_md: string;
  read_at?: string | null;
  created_at: string;
}

export interface ProjectMemberItem {
  user_id: string;
  username: string;
  display_name: string;
  role: "admin" | "member" | "viewer";
  joined_at: string;
}

export interface InviteItem {
  id: string;
  code_prefix: string;
  role: string;
  max_uses: number | null;
  uses_count: number;
  expires_at: string | null;
  revoked: boolean;
  expired: boolean;
  created_at: string;
}

export interface TokenItem {
  id: string;
  name: string;
  token_prefix: string;
  agent_id?: string | null;
  agent_slug?: string | null;
  project_id?: string | null;
  project_slug?: string | null;
  scopes: string[];
  last_used_at?: string | null;
  created_at: string;
}

export interface NetworkAddress {
  ip: string;
  kind: "tailscale" | "lan" | "other";
  label: string;
  hub_url: string;
  mcp_url: string;
}
