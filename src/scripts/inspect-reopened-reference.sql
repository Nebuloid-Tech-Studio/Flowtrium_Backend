-- Optional operator diagnostic only. Read-only; never applies a progress repair.
-- The UI uses current workflow state, so older stored percentages need no blanket update.
BEGIN READ ONLY;
SELECT t.id, t."organizationId", t."parentTaskId", t."assigneeId", t.progress,
       s.name AS stored_status, s."isCompleted", t."updatedAt"
FROM tasks t JOIN task_statuses s ON s.id = t."statusId"
WHERE t.id IN ('372c4e0d-2eb1-4c17-9616-5be693750221', 'a454d333-8ede-47cc-b249-e30d9d1505b3');
SELECT "taskId", action, details, "createdAt"
FROM task_activity_logs
WHERE "taskId" IN ('372c4e0d-2eb1-4c17-9616-5be693750221', 'a454d333-8ede-47cc-b249-e30d9d1505b3')
ORDER BY "taskId", "createdAt";
ROLLBACK;
