export const DESCRIPTION = 'Get a task by ID from the task list'

export const PROMPT = `Use this tool to retrieve a task by its ID from the task list.

## When to Use This Tool

- When you need the full description and context before starting work on a task
- To understand task dependencies (what it blocks, what blocks it)
- After being assigned a task, to get complete requirements

## Output

Returns full task details:
- **subject**: Task title
- **description**: Detailed requirements and context
- **status**: 'pending', 'in_progress', or 'completed'
- **blocks**: Tasks waiting on this one to complete
- **blockedBy**: Tasks that must complete before this one can start
- **metadata**: Optional structured fields such as in-scope items, out-of-scope items, acceptance criteria, and verification notes

## Tips

- After fetching a task, verify its blockedBy list is empty before beginning work.
- Before starting, extract the task's scope, deliverable, and acceptance criteria from the description.
- If the task description is too vague to execute safely, ask the lead for clarification instead of guessing.
- Treat one task as one bounded assignment. If it actually contains multiple unrelated workstreams, raise that before starting.
- Use TaskList to see all tasks in summary form.
`
