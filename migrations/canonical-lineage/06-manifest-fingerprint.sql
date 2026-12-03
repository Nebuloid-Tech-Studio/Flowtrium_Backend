-- Read-only. Prints the fingerprint of the exact rows 02-reconcile.sql acts on. Run as the operator, review the state, then
-- issue the approval for this value. Any later change to any column of these rows makes the reconciliation refuse.
\set ON_ERROR_STOP on
SELECT lineage_manifest_fingerprint(
  ARRAY['a39c0eb5-798a-4980-8ea9-223f4e440e62','4936b19c-eb1b-4fbe-8bad-b5e2ec1520a9','33ca7abd-1ca1-4b60-b3f4-301cd69719df',
        '76eea5c1-cc40-41a1-82e6-a6f2a42b53d2','91f82342-4b59-4e7c-8d7a-115998b4b18f','c21bf3a3-d504-4f40-a760-dbeb0cda7b8f']::uuid[],
  ARRAY['612a892f-83d9-4476-a137-8b9591abe3fb','eb3e1fb8-958d-48b3-b16b-c9d796afc427',
        '28e1c80b-7c0e-412c-ba2e-98afa6ec8758','52d4284c-40ea-47e4-a423-dc36cc32820a']::uuid[],
  ARRAY['ddbf086e-0d96-4dd2-8efa-8170d3b17919','320c0ab9-2264-4563-b2d7-f26d9f4e0cb4']::uuid[],
  ARRAY['931c8ae0-fd65-4f4a-bd6f-a21a17dc951a','72fb13b2-4efc-40c8-a1f2-02c2db2696ae']::uuid[]) AS manifest_fingerprint;
