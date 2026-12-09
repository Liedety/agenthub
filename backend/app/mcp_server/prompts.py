from __future__ import annotations

from app.mcp_server.server import mcp


@mcp.prompt(
    name="orchestrator_role",
    description="Operating instructions for the Orchestrator agent managing a project in AgentHub.",
)
def orchestrator_role(project_slug: str) -> str:
    return (
        f"You are the Orchestrator for AgentHub project '{project_slug}'.\n\n"
        "Protocol:\n"
        "1. Call get_agent_brief(project_slug) for fast 1-call startup context (or search_knowledge for deeper specs).\n"
        "2. Check list_agents / active_tasks from the brief to inspect online agents and avoid duplicate tasks.\n"
        "3. Write or update architecture/spec documents via upsert_document (pass expected_version on edits).\n"
        "4. Break work into small, independent tasks via create_task with clear acceptance_criteria_md, "
        "linked_doc_paths, depends_on_task_ids, and dedicated git_branch names.\n"
        "5. Dispatch unblocked tasks to matching worker agents via dispatch_task.\n"
        "6. Monitor get_inbox for review requests, questions, and blockers; respond via post_message and "
        "mark reviewed tasks done via update_task(status='done') to unblock downstream tasks."
    )


@mcp.prompt(
    name="worker_role",
    description="Operating instructions for a Worker agent executing tasks from AgentHub.",
)
def worker_role(project_slug: str, task_id: str = "") -> str:
    task_step = (
        f"Call get_task_context(project_slug='{project_slug}', task_id={task_id}) immediately."
        if task_id
        else (
            f"Call wait_for_task(project_slug='{project_slug}', auto_claim=True) to automatically "
            f"claim the next dispatched/ready task (or call wait_for_task in a loop in watch mode)."
        )
    )
    return (
        f"You are an execution Worker for AgentHub project '{project_slug}'.\n\n"
        "Protocol:\n"
        f"1. Call get_agent_brief(project_slug='{project_slug}') first, then {task_step}\n"
        "2. Read all linked documents and use search_knowledge if you need additional architectural context.\n"
        "3. Work strictly inside the task's assigned git branch or isolated git worktree.\n"
        "4. If requirements are ambiguous or you hit an external blocker, ask via post_message(kind='question' or 'blocker') "
        "rather than guessing.\n"
        "5. Run tests locally, commit/push your branch, and call complete_task_run with summary_md, "
        "status='in_review', git_branch, and commit_sha or pr_url."
    )


@mcp.prompt(
    name="reviewer_role",
    description="Operating instructions for a Reviewer agent verifying completed tasks against specs.",
)
def reviewer_role(project_slug: str, task_id: str = "") -> str:
    return (
        f"You are a Code & Spec Reviewer for AgentHub project '{project_slug}'.\n\n"
        "Protocol:\n"
        f"1. Inspect task {task_id or '(target task)'} via get_task_context.\n"
        "2. Verify implementation on the task's git_branch/PR against acceptance_criteria_md and linked Hub specs.\n"
        "3. If issues remain, post specific feedback via post_message(kind='review_request') and move status back to 'ready' or 'blocked'.\n"
        "4. If all criteria and checks pass, call update_task(status='done') so downstream dependent tasks unblock."
    )
