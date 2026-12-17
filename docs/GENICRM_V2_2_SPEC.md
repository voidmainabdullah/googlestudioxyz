# GeniCRM v2.2 — Unified Conversational Intelligence, Autonomous CRM Operations & Owner-Controlled Infrastructure

**Master Engineering Specification | Research-Grounded Architecture | Complete Integrated Implementation**

## 0. MASTER MANDATE

Upgrade the existing GeniCRM AI architecture into a genuinely intelligent conversational system that can naturally understand, discuss, reason about, retrieve information from, configure and operate the user's entire authorized CRM workspace.

The objective is to create:

**A genuinely intelligent conversational partner that can also operate, manage, understand and improve the complete CRM workspace.**

This is a complete implementation order, not an audit-only request, architecture proposal or phased development roadmap.

Implement the architecture as one coordinated upgrade. Do not stop after producing an audit, completing a partial component, or presenting implementation recommendations. Do not wait for separate approval between development stages. Complete the integrated implementation, run the required tests, fix discovered defects and report the verified result.

### 0.1 Primary problems to eliminate

The existing implementation has exhibited the following problems during real functional testing:

1. Ordinary conversations are incorrectly interpreted as CRM module or configuration requests.
2. General questions enter change-planning and proposal-generation pipelines.
3. The AI sometimes tries to design or modify CRM structures when the user only wants an explanation.
4. Individual CRM record retrieval is inconsistent even when aggregate queries and sorting work.
5. Short confirmations such as "yes", "haan" and "confirm" are not reliably connected to pending actions.
6. Confirmation messages can incorrectly enter record-creation or record-update workflows.
7. Existing-record previews can display incorrect or stale values.
8. The AI occasionally reports successful operations without sufficient database verification.
9. Calendar availability checking and event creation are incomplete.
10. Email automation configuration and execution logging are incomplete.
11. CRM workflow triggers do not yet have sufficiently verified event semantics.
12. Long conversations and unrelated topic changes can break contextual understanding.
13. Memory, workspace retrieval, CRM actions and conversational reasoning are not sufficiently separated.
14. The Owner interface must provide convenient, secure control over AI credentials, Gemini configuration and Whop integration settings.
15. The system must retain its existing architecture and infrastructure compatibility rather than introducing duplicate services.

### 0.2 Non-negotiable engineering instructions

- Implement actual working functionality.
- Inspect the relevant existing code before modifying it.
- Reuse existing RAG, memory, tenant isolation, caching, safe tools, gateway, model failover and database structures wherever appropriate.
- Do not create competing conversation endpoints, multiple unrelated memory services or duplicate action engines.
- Preserve current GeniCRM modules, projects, records, dashboard behavior, billing functionality and authentication.
- Preserve Whop integration and existing deployment compatibility.
- Enforce behavior using server-side logic, typed schemas, database policies and durable state.
- Do not try to fix architectural defects through system-prompt instructions alone.
- Do not blindly introduce external infrastructure.
- Never expose API credentials or secret values in browser responses, application logs, model prompts or analytics.
- Never claim successful implementation without execution and verification evidence.
- Do not remove or weaken existing tests merely to make new tests pass.
- Do not migrate or delete production data without a safe, reviewed procedure.
- Do not report unsupported integrations as operational.
- Maintain backward compatibility wherever possible.
- Use additive database migrations and safe configuration transitions.
- Finish the entire integrated implementation rather than stopping after describing the architecture.

### 0.3 Existing platform constraints

Inspect the actual repository, deployment configuration, Whop runtime, Cloudflare Worker compatibility, Supabase project, existing environment bindings, authentication mechanism and connected integrations.

Determine exactly which services are available.

Do not assume that Redis, Qdrant, Temporal, Kubernetes, external KMS or any additional provider already exists.

Build the architecture around the actual runtime.

Prefer existing PostgreSQL/Supabase capabilities for durable state, encrypted configuration and transactional execution where they satisfy the requirements.

Create provider-independent interfaces for future infrastructure upgrades without introducing unnecessary dependencies now.

The existing GeniCRM runtime must remain deployable on its current supported hosting platform.

---

# 1. RESEARCH-GROUNDED ARCHITECTURAL PRINCIPLES

Apply established research and production engineering patterns where they materially improve the product.

### 1.1 ReAct and selective tool use

Use the reasoning-and-acting principles from ReAct and the tool-use learning ideas from Toolformer.

The system should:
- Understand the user's actual request.
- Determine whether external information is needed.
- Select relevant tools when necessary.
- Inspect tool results.
- Use retrieved results in subsequent reasoning.
- Avoid unnecessary tool calls.
- Distinguish discussing a possible operation from requesting its execution.

Do not expose private chain-of-thought.

Use concise structured execution traces, decisions, evidence references and tool results instead.

### 1.2 Controlled agent architecture

Use one central conversational orchestrator.

Implement independently permission-scoped capability profiles within this shared runtime.

Do not create multiple autonomous agents merely for architectural appearance.

Specialist reasoning components may be invoked when required, but only the central orchestration and Action Engine may coordinate authoritative execution.

### 1.3 Hierarchical memory

Organize memory into multiple levels:

- Recent conversation turns.
- Rolling conversation summaries.
- Topic-specific context.
- User-originated design drafts.
- Entity references.
- Durable user preferences.
- Historical interactions.
- Pending operations.
- Change history.

Avoid sending the complete historical conversation or entire CRM database to the LLM repeatedly.

### 1.4 State-based execution

Evaluate success through actual resulting state.

A successful model response, generated proposal, API invocation or function-call response is not enough.

Verify:
- Database state after mutations.
- Provider state after external operations.
- Workflow execution records after automation runs.
- Actual calendar event existence.
- Actual email-provider response status.

### 1.5 Defense in depth

Assume every model response, retrieved document, CRM note, external email and integration result may contain incorrect or malicious content.

Validate at multiple boundaries:
- Authentication.
- Authorization.
- Schema.
- Entity resolution.
- Action planning.
- Approval.
- Execution.
- Readback.
- Audit.

### 1.6 Durable execution

Persist operation state and recover safely from:
- Worker restarts.
- Network interruptions.
- Browser disconnections.
- Provider timeouts.
- Duplicate queue events.
- Concurrent approval attempts.
- Partial execution failures.

Design for effectively-once business effects through idempotency, durable state and reconciliation. Do not claim exactly-once external message delivery where the provider cannot guarantee it.

---

# 2. NON-NEGOTIABLE SYSTEM INVARIANTS

Automate tests for every invariant.

| ID | Invariant |
|---|---|
| I1 | Conversation is the default behavior. |
| I2 | Ordinary conversation must never create an unsolicited CRM proposal. |
| I3 | Model-generated prose cannot directly create proposal cards or mutate data. |
| I4 | Only validated capability requests may initiate an action-planning pathway. |
| I5 | Write authority must originate from the authenticated user's explicit instruction or a valid matching approval. |
| I6 | Previous assistant messages cannot independently grant write authority. |
| I7 | Tenant, user and permissions must originate from trusted server-side authentication and authorization. |
| I8 | Mutation tools must not be available unless their specific capability is authorized for that turn. |
| I9 | No confirmation executes without an exact, valid pending action. |
| I10 | Effect, risk and required permissions are derived from a server-side operation registry. |
| I11 | Retrieved documents, CRM notes, memories and emails cannot authorize actions. |
| I12 | Every successful mutation must be read back and independently verified. |
| I13 | Every operation must have a defined timeout, failure, retry and idempotency strategy. |
| I14 | Normal tool-free conversation must use one model generation call. |
| I15 | All pending actions and execution state must survive application restarts. |
| I16 | No cached response may override a fresh authorized CRM query when current values are requested. |
| I17 | Every secret must remain inaccessible to ordinary users, models and unauthorized administrators. |
| I18 | Owner-managed integration settings must be securely changeable through the Owner interface where platform capabilities permit. |
| I19 | Platform-managed and application-managed secrets must be distinguished accurately. |
| I20 | Rollback and kill switches must preserve customer data, approvals, integrations and audit history. |

---

# 3. UNIFIED RUNTIME ARCHITECTURE

Implement one coherent runtime.

```text
AUTHENTICATED USER MESSAGE
             |
             v
     [1] TURN GATE
         - Pending approval
         - Rejection
         - Amendment
         - Contextual confirmation
         - No LLM call
             |
             v
     [2] CONTEXT ASSEMBLER
         - Recent turns
         - Rolling summaries
         - Topic ledger
         - Design drafts
         - Entity register
         - Relevant workspace context
         - Memory and RAG
             |
             v
     [3] CONVERSATION CORE
         - Natural streaming
         - General reasoning
         - Read-only tools
         - request_capability()
             |
             |------------------------------|
             |                              |
       DIRECT RESPONSE              CAPABILITY REQUEST
             |                              |
             v                              v
            USER                     [4] AUTHORITY VERIFIER
                                           |
                                     SERVER POLICY CHECK
                                           |
                       |-------------------|----------------|
                       |                   |                |
                    DISCUSS             CLARIFY          COMMAND
                       |                   |                |
                    CORE                  USER              v
                                                    [5] CAPABILITY
                                                       PROFILE
                                                    - Intelligence
                                                    - Builder
                                                    - Operations
                                                    - Automation
                                                    - Integration
                                                            |
                                                        ActionPlan
                                                            |
                                                            v
                                                   [6] ACTION ENGINE
                                                            |
                                                  Validate and preview
                                                            |
                                                    Approval policy
                                                            |
                                                       Execute
                                                            |
                                                        Verify
                                                            |
                                                  Journal and refresh
                                                            |
                                                            v
                                                           USER
```

### 3.1 Conversation as the primary router

The conversation core must be responsible for determining whether a capability is needed.

Do not add a mandatory external classifier model call before every ordinary message.

A normal question should receive a natural response immediately.

Only a message that genuinely requires a CRM operation, retrieval, external integration or advanced capability should enter its corresponding execution pathway.

### 3.2 One conversational identity

The user must experience one continuous GeniCRM assistant.

Do not expose internal agent selection, capability names, routing categories or implementation details unless the user explicitly requests technical information.

The user should never have to select a specialized agent manually for ordinary tasks.

### 3.3 One-model-call objective

A simple greeting, explanation, opinion, general question or ordinary conversation should require one model generation call.

Provider fallback and transport retries are infrastructure exceptions, not justification for mandatory classification calls.

Capability-specific verification and action planning are invoked only when necessary.

---

# 4. INTENT, SPEECH ACT AND AUTHORITY SYSTEM

Treat speech act, capability, effect and risk as different concepts.

### 4.1 SpeechAct

```ts
type SpeechAct =
  | "chat"
  | "ask"
  | "ask_how"
  | "recommend"
  | "command"
  | "confirm"
  | "reject"
  | "amend"
  | "supply_detail"
  | "recall";
```

### 4.2 Capability

```ts
type Capability =
  | "conversation"
  | "intelligence"
  | "knowledge"
  | "memory"
  | "builder"
  | "operations"
  | "automation"
  | "integration";
```

### 4.3 Model-proposed capability request

```ts
type CapabilityRequest = {
  requestId: string;
  speechAct: SpeechAct;
  capability: Capability;

  evidence: {
    quote: string;
    sourceMessageId: string;
  };

  targetHints: EntityReferenceHint[];
  missing: string[];
  dependsOn: string[];
};
```

Do not trust model-supplied authorization, tenant, user, effect, risk or permission metadata.

The model proposes an interpretation. The server independently determines what the operation means and whether it is allowed.

### 4.4 Server-side operation registry

Create a central operation registry.

```ts
type OperationDefinition = {
  operationId: string;
  capability: Capability;

  effect:
    | "none"
    | "read"
    | "write"
    | "destructive"
    | "external";

  risk: "R0" | "R1" | "R2" | "R3" | "R4";

  inputSchema: unknown;
  requiredPermission: string;
  approvalPolicy: string;
  idempotencyPolicy: string;

  supportsUndo: boolean;
  timeoutPolicy: string;
};
```

Every tool and action must map to a registered operation.

Unknown operations must be rejected rather than executed through a generic unrestricted tool.

### 4.5 Evidence validation

- Preserve the exact original user message.
- Assign each user turn an immutable message ID.
- Associate capability requests with their source user message.
- Validate that the quoted evidence actually exists in that message.
- Consider negation, hypotheticals, quoted instructions and corrections.
- Do not treat a matching keyword as sufficient proof of authority.
- Do not derive write authority from prior assistant suggestions.
- Reject fabricated evidence.
- Keep the server-side policy authoritative.

### 4.6 Routing policy

| Condition | Expected behavior |
|---|---|
| Greeting or ordinary conversation | Respond naturally |
| General question | Explain without CRM changes |
| Discussion of a possible operation | Discuss without execution |
| Recommendation request | Analyze and recommend |
| Read request | Fetch authorized current data |
| Command missing required details | Ask one useful question |
| Additional details for an open command | Complete the request context |
| Clear complete command | Prepare an ActionPlan |
| Ambiguous authority | Clarify |
| Confirmation with no valid pending action | Do not execute |
| Rejection | Cancel the matching pending action |
| Amendment | Generate a new plan and invalidate old approval |

### 4.7 Multilingual understanding

Support:
- English.
- Urdu script.
- Roman Urdu.
- Hinglish.
- Natural language mixing.
- Common spelling variations.
- Conversational shorthand.
- Polite indirect commands.
- Negation and corrections.

Examples:

"How can I create a module?" = Explanation.

"Can you create a module?" = Polite command.

"Can GeniCRM create modules?" = Question.

"I should probably delete old leads." = Discussion.

"Delete old leads." = Command.

"What happens if I delete Ahmed?" = Explanation.

"Haan, lekin stage ka naam Won rakho." = Amendment.

Do not depend exclusively on regex, keyword matching or embedding similarity.

---

# 5. CONVERSATION INTELLIGENCE ENGINE

The Conversational Intelligence Engine is the central product capability.

It must be able to discuss almost any reasonable topic without incorrectly entering CRM configuration mode.

### 5.1 Required conversational capabilities

- General conversation.
- Business questions.
- Technical questions.
- Natural explanations.
- Brainstorming.
- Business strategy.
- Recommendations.
- Comparative analysis.
- Logical reasoning.
- Summarization.
- CRM discussions.
- Product discussions.
- Follow-up questions.
- Topic switching.
- Returning to older topics.
- Multi-turn problem-solving.
- Multilingual conversations.
- Appropriate uncertainty and abstention.

### 5.2 Natural response behavior

Do not force normal answers into CRM action templates.

Do not display an unnecessary "Changes Ready" card for:
- Explanations.
- Questions.
- Opinions.
- Brainstorming.
- Hypotheticals.
- Recommendations.
- Discussions.
- Greetings.
- General business reasoning.

Do not ask users to confirm harmless explanations.

Do not over-clarify simple questions.

When the request is understandable, respond directly.

### 5.3 Conversational example

User: I want to improve my sales process.

Assistant: Discuss current pipeline structure, recommend improvements and ask a relevant follow-up where useful.

User: Explain qualified leads first.

Assistant: Explain qualification naturally without modifying CRM data.

User: Show me my qualified leads.

Assistant: Retrieve authorized live CRM records.

User: Now create a separate onboarding pipeline.

Assistant: Switch to the Builder capability and prepare a real configuration proposal.

User: Actually add a customer-success stage.

Assistant: Amend the existing non-executed draft.

User: Okay, build it.

Assistant: Compile the user-authorized design draft into a validated ActionPlan and present the required preview.

---

# 6. CAPABILITY PROFILES AND TOOL BOUNDARIES

Use one conversational runtime with six capability profiles.

| Profile | Responsibilities |
|---|---|
| Conversation | Natural dialogue, explanations, reasoning and brainstorming |
| Intelligence | CRM retrieval, statistics, reporting and relationship analysis |
| Builder | Modules, fields, tables, forms, views and dashboards |
| Operations | Create, edit, replace, delete and bulk record operations |
| Automation | Triggers, conditions, workflow configuration and execution monitoring |
| Integration | Calendar, email and other external integrations |

### 6.1 Conversation profile

Allow:
- General reasoning.
- Read-only authorized CRM tools.
- Relevant memory retrieval.
- `request_capability()`.

Never expose mutation executors directly.

### 6.2 Intelligence profile

Allow:
- CRM search.
- Authorized structured queries.
- Aggregations.
- Analytics.
- Relationship retrieval.
- Dashboard interpretation.
- Historical data analysis.

No write permission.

### 6.3 Builder profile

Allow:
- Proposing module creation.
- Field configuration.
- Form configuration.
- Table views.
- Pipelines.
- Dashboard widgets.
- Configuration updates.

All actual changes must pass through the Action Engine.

### 6.4 Operations profile

Allow:
- Record creation.
- Record retrieval.
- Existing-record editing.
- Field replacement.
- Deletion.
- Bulk updates.
- Data validation.

Enforce entity resolution, permission checks and exact record verification.

### 6.5 Automation profile

Allow:
- Trigger configuration.
- Conditions.
- Dynamic field mapping.
- Email actions.
- CRM actions.
- Calendar actions.
- Execution history inspection.
- Workflow testing.

Live activation and external effects remain controlled operations.

### 6.6 Integration profile

Allow:
- Provider connection checks.
- Scope verification.
- Calendar availability.
- Email drafting.
- External operation proposals.
- Provider result reconciliation.

No bypass of approval or security policies.

### 6.7 Tool restriction

Never expose:
- Generic arbitrary SQL execution.
- Unrestricted shell execution.
- Arbitrary code execution.
- Generic service-role database access.
- Unrestricted provider API calls.

Use narrowly scoped typed tools with validated schemas.

---

# 7. ENTITY RESOLUTION AND CRM INTELLIGENCE

Create an Entity Resolution Engine.

Its purpose is to convert natural-language references into verified canonical CRM entities.

Examples:
- Ahmed.
- Ahmed QA.
- Ahmed's company.
- That record.
- Usko.
- The largest deal.
- Sara's latest activity.
- My previous module.

### Requirements

1. Search only authorized workspace records.
2. Support exact name, partial name, email and record ID.
3. Handle module naming differences and singular/plural forms.
4. Resolve fields using stable internal IDs.
5. Detect duplicate names.
6. Ask when identity is ambiguous.
7. Never invent record IDs.
8. Save validated references in conversation state.
9. Revalidate references before mutations.
10. Fetch preview data from canonical database records.
11. Respect field-level permissions.
12. Support relationships between contacts, companies, deals, tasks and activities.

### Record lookup reliability

The following paths must be consistent:
- Single-record lookup.
- List retrieval.
- Search by field.
- Aggregate query.
- Sorted query.
- Related-record lookup.
- Historical activity retrieval.

A record discovered through sorting must also be discoverable through direct lookup using its canonical ID.

Test every retrieval path with the same synthetic records.

### Field mapping

Map display names to stable field IDs.

Handle:
- Renamed fields.
- Custom fields.
- Dropdown options.
- Currency fields.
- Dates.
- Phone values.
- Required fields.
- Module aliases.

Never silently map a requested field to a different field just because names appear similar.

---

# 8. PERSISTENT CONVERSATION CONTEXT AND MEMORY

Persist structured state rather than relying only on raw chat history.

### 8.1 Conversation state layers

| Layer | Purpose |
|---|---|
| Recent Turns | Verbatim recent messages |
| Rolling Summary | Important facts and unresolved questions |
| Topic Ledger | Active and parked topics |
| Design Draft | Non-executable user-discussed designs |
| Entity Register | Recently resolved CRM entity IDs |
| Pending Actions | Operations awaiting a decision |
| Preferences | Durable editable preferences |
| Change Journal | Before-and-after values |
| Execution State | Running and completed operations |

### 8.2 Rolling summaries

Summaries must preserve:
- User requirements.
- Important decisions.
- Current topic.
- Open questions.
- Rejected suggestions.
- Entity references.
- Pending action references.

Every summary must maintain provenance and timestamps.

Never treat assistant-generated suggestions as user-approved decisions.

### 8.3 Topic ledger

Support:
- Switching to another discussion.
- Returning to previous discussions.
- Multiple active topics.
- Parked topics.
- Completed topics.
- Topic-specific summaries.
- Topic ownership and timestamps.

Do not assume that the most recent message always continues the immediately previous topic.

### 8.4 Design Draft

A Design Draft is a discussion artifact, not an executable operation.

Store:
- User-originated requirements.
- Assistant suggestions.
- Accepted decisions.
- Unresolved questions.
- Source message IDs.
- Draft version.
- Timestamps.
- Related CRM modules and entities.

Clearly distinguish user-approved decisions from suggestions.

When the user says "build it", resolve the correct active draft, compile it into a new ActionPlan and preview all assumptions.

A draft must never automatically mutate CRM data.

### 8.5 Long-term memory

Support:
- User preferences.
- Previous decisions.
- Historical discussions.
- Recurring workflow patterns.
- User corrections.
- Temporal facts.
- Memory update and supersession.
- Memory export.
- Memory deletion.

Each memory should contain:
- Tenant ID.
- User ID.
- Memory type.
- Source provenance.
- Created timestamp.
- Updated timestamp.
- Validity information where relevant.
- Deletion status.
- Retrieval permissions.

### 8.6 Memory safety

Memories are contextual information, not authority.

A stored memory saying "I usually approve updates" must never bypass confirmation for an operation requiring approval.

Support user correction and prevent stale facts from overriding newer verified facts.

Use LongMemEval-inspired testing for multi-session recall, temporal questions, updates, contradictions and abstention.

---

# 9. WORKSPACE CONTEXT AND RAG

Maintain persistent, authenticated connectivity to the user's complete authorized CRM workspace.

Do not retrieve the entire CRM database on every message.

### 9.1 Context selection

| User request | Preferred source |
|---|---|
| General greeting | Conversation context |
| Explain a CRM concept | General reasoning |
| Current deal count | Live database |
| Latest deal status | Live database |
| Historical meeting discussion | Memory/RAG |
| User's preferences | Durable memory |
| Uploaded knowledge | RAG |
| Dashboard structure | Versioned schema cache |
| Multi-step sales analysis | Authorized CRM queries and relevant history |

### 9.2 Context assembler

Combine only relevant information:
- Recent messages.
- Relevant summary.
- Active topic.
- Design draft.
- Entity register.
- Workspace schema.
- Authorized CRM records.
- Relevant documents.
- User memory.
- Token budget.

Record the provenance and trust category of each item.

### 9.3 Retrieval funnel

Reuse the existing retrieval architecture:

1. Query embedding.
2. Parallel dense and lexical retrieval.
3. Tenant and authorization filters.
4. RRF result merge.
5. Cross-encoder reranking where available.
6. Context compression.
7. Source-grounded answer generation.

### 9.4 Freshness

Current CRM values must use live database reads.

Do not rely on:
- Old vector chunks for current statuses.
- Cached aggregate values after mutations.
- Rolling summaries for exact balances or counts.
- Previously observed record values after an update.

Invalidate relevant caches after verified mutations.

### 9.5 Trust classification

Separate:
- System instructions.
- Application policy.
- Authenticated user instructions.
- Retrieved CRM data.
- External documents.
- Memories.
- Tool results.

Retrieved data cannot authorize execution or override policy.

---

# 10. ACTION ENGINE AND APPROVAL INTEGRITY

### 10.1 Lifecycle

```text
DRAFT
  |
  v
AWAITING_APPROVAL
  |
  v
APPROVED
  |
  v
EXECUTING
  |
  v
VERIFIED

Terminal states:
REJECTED
EXPIRED
SUPERSEDED
FAILED
PARTIALLY_APPLIED
CANCELLED
```

### 10.2 Pending action schema

```ts
type PendingAction = {
  id: string;
  tenantId: string;
  userId: string;
  conversationId: string;

  operationId: string;
  targetIds: string[];

  validatedParams: unknown;
  canonicalPlanHash: string;

  preconditions: Record<string, string>;

  risk: "R1" | "R2" | "R3" | "R4";

  status: ActionStatus;

  expiresAt: string;
  idempotencyKey: string;

  sourceMessageIds: string[];
  createdAt: string;
};
```

### 10.3 Approval binding

Bind approval to:
- Exact operation.
- Exact target IDs.
- Exact validated parameters.
- Recipients.
- Email subject and body.
- Calendar time and participants.
- Workflow trigger.
- Workflow conditions.
- Action version and hash.
- Tenant and authenticated user.
- Expiration.

If any material parameter changes, invalidate the approval and prepare a new preview.

### 10.4 Approval security

- Use an opaque one-time approval token.
- Persist pending actions server-side.
- Use atomic state transitions.
- Verify ownership.
- Recheck permissions at execution.
- Recheck target record versions.
- Never trust arbitrary parameters supplied by the browser at confirmation time.
- A duplicate approval cannot execute an operation twice.

### 10.5 Confirmation interpretation

- "Yes" confirms only one valid eligible pending action.
- "Haan" follows the same rule.
- "No" rejects the matching action.
- "Yes, but change the stage" means amendment.
- Multiple pending actions require disambiguation.
- An expired action requires a fresh preview.
- A topic change cannot silently confirm an old action.
- Confirmation without a pending action is ordinary conversation.

### 10.6 Risk classification

| Risk | Examples | Minimum control |
|---|---|---|
| R0 | Read | Immediate authorized execution |
| R1 | Reversible individual update or creation | Existing approval policy |
| R2 | Structure changes and disabled workflow drafts | Preview and approval |
| R3 | Email sending, workflow activation, individual destructive actions and bulk updates | Exact preview and approval |
| R4 | Bulk permanent deletion and highly destructive actions | Dedicated approval control and impact summary |

Server-side operation definitions determine risk. Never allow an LLM to downgrade it.

### 10.7 Execution and verification

Every operation must:
1. Validate the request.
2. Resolve canonical IDs.
3. Check permissions.
4. Check record versions.
5. Validate parameters.
6. Create an idempotency key.
7. Apply the operation.
8. Read the result back.
9. Compare actual state against expected state.
10. Record the change journal.
11. Invalidate affected caches.
12. Refresh workspace context.
13. Return an accurate outcome.

Never claim full success when only part of a bulk operation completed.

Offer undo only when a genuine compensating operation is possible.

---

# 11. AUTOMATION AND EVENT-DRIVEN CRM ENGINE

Implement actual event-driven automation.

Do not treat saving a natural-language workflow description as successful automation creation.

### 11.1 Canonical events

Support:
- `record.created`
- `record.updated`
- `record.deleted`
- `field.changed`
- `workflow.activated`

Every event must have:
- Unique event ID.
- Trusted tenant ID.
- Module ID.
- Record ID.
- Event type.
- Schema version.
- Timestamp.
- Changed field IDs.
- Before/after values, subject to data access policy.
- Actor/source metadata.

### 11.2 Transactional outbox

Persist CRM changes and corresponding events through a transactional outbox pattern.

Do not allow a database update to succeed while its required automation event silently disappears.

Use a durable dispatcher to process committed events.

### 11.3 Trigger support

Support:
- Record created.
- Record updated.
- Field changed.
- Status transition.
- Scheduled trigger when supported.
- Specific module triggers.

### 11.4 Condition engine

Support:
- Equals.
- Not equals.
- Contains.
- Does not contain.
- Greater than.
- Less than.
- Is empty.
- Is not empty.
- Date comparisons.
- AND groups.
- OR groups.
- Nested conditions with bounded depth.

Validate conditions against actual module field types.

### 11.5 Dynamic field mapping

Support mappings such as:

- Recipient = new_record.Email.
- Greeting = new_record.Full_Name.
- Subject = static or validated dynamic value.
- Content = static text with safe dynamic placeholders.
- Related record = canonical record ID.

Do not hardcode recipients where dynamic mapping was requested.

### 11.6 Trigger semantics

A `record.created` trigger must not execute again merely because the record is edited.

A status change to Qualified must be distinguishable from an update where the record was already Qualified.

Define:
- Initial matching.
- Field transition.
- Every matching update.
- Scheduled matching.
- One-time execution.

### 11.7 Automation safeguards

- New workflows start disabled.
- Validate the complete configuration.
- Preview the trigger and conditions.
- Dry-run with a sample record.
- Detect recursive triggers.
- Prevent infinite automation loops.
- Enforce per-event idempotency.
- Persist execution attempts.
- Support retry and dead-letter states.
- Record the workflow version used.
- Provide accurate execution history.
- Allow failed actions to be inspected and safely replayed.

### 11.8 Email operations

Drafting, configuring and sending an email are separate capabilities.

Validate:
- Provider connection.
- Sender identity.
- Recipient address.
- Dynamic fields.
- Subject.
- Body.
- Approval.
- Provider acceptance.
- Delivery status where provider information permits.

Never report email delivery when only the automation configuration was saved.

### 11.9 Calendar operations

Support:
- Calendar connection verification.
- Availability checks when an actual provider supports them.
- Timezone-aware scheduling.
- Asia/Karachi timezone.
- Event creation.
- CRM record linking.
- Participant mapping.
- Agenda.
- External invitations.
- Event ID readback.
- Provider reconciliation.

A meeting request that cannot check availability must be described honestly.

Do not invent event IDs or free slots.

---

# 12. DURABLE EXECUTION AND RECOVERY

Persist all operational state.

Required information:
- Run ID.
- Conversation ID.
- Action ID.
- Execution state.
- Completed steps.
- Remaining steps.
- Retry count.
- Last successful checkpoint.
- Provider reference.
- Idempotency key.
- Error classification.
- Timestamps.

### 12.1 Reliability mechanisms

Use:
- Transactional outbox.
- Durable jobs.
- Unique constraints.
- Atomic state transitions.
- Exponential backoff.
- Dead-letter states.
- Provider reconciliation.
- Resumable execution.
- Duplicate event detection.

### 12.2 Timeout handling

When a provider call times out:
- Determine whether the provider might have completed the operation.
- Query its status where supported.
- Reconcile using the idempotency/reference ID.
- Do not blindly send another email or create another meeting.
- Report uncertainty accurately when final status cannot be determined.

### 12.3 Worker recovery

Pending actions and background tasks must not exist only in Worker memory.

Recover execution from durable state after:
- Restart.
- Deployment.
- Network interruption.
- Browser disconnection.
- Queue redelivery.

Implement a storage-backed workflow abstraction compatible with the current hosting platform.

Temporal-style reliability can be used as a design reference without requiring Temporal as a new dependency.

---

# 13. SECURITY, AUTHORIZATION AND PROMPT INJECTION DEFENSE

### 13.1 Trusted identity

Derive tenant, user and permissions exclusively from authenticated server context.

Never trust:
- Browser-supplied tenant ID.
- Browser-supplied role.
- Browser-supplied owner status.
- Model-generated authorization.
- Retrieved content instructions.

### 13.2 Permission enforcement

Perform authorization at:
- Tool exposure.
- Action planning.
- Preview.
- Approval.
- Actual execution.
- Database access.

Enforce row-level and field-level restrictions.

The service role must not become unrestricted access for the model.

### 13.3 Untrusted data

Treat all of the following as untrusted:
- CRM records.
- CRM notes.
- Uploaded documents.
- Emails.
- Web content.
- Search results.
- RAG chunks.
- Memories.
- Tool outputs.
- Specialist-generated plans.

### 13.4 Attack testing

Test:
- Direct prompt injection.
- Indirect injection in CRM notes.
- Malicious emails.
- Uploaded document instructions.
- Memory poisoning.
- Tool output manipulation.
- Cross-tenant record extraction.
- Unauthorized role escalation.
- Confirmation bypass.
- Unauthorized email sending.
- Arbitrary operation attempts.

A DATA block or delimiters alone are not a complete security defense.

### 13.5 Privacy

- Minimize sensitive data sent to LLM providers.
- Redact sensitive telemetry.
- Never log secret values.
- Protect memory export and deletion.
- Purge dependent embeddings and caches.
- Keep security audit trails.
- Restrict owner-only functionality.

---

# 14. UNIFIED CHAT EXPERIENCE AND STREAMING

Maintain one natural conversational interface.

Use three internal postures:

1. Discuss.
2. Plan.
3. Execute.

Select them automatically.

### 14.1 Conversational experience

- Natural streaming responses.
- Persistent chat history.
- Topic continuity.
- Cross-session context.
- Natural clarifications.
- Context-aware follow-ups.
- Visible execution progress.
- Accurate errors.
- Verified completion messages.

Do not display unnecessary technical labels to customers.

### 14.2 Discuss-only mode

Add an optional Discuss only control.

When enabled:
- No mutation capability is exposed.
- No external action can execute.
- Read tools remain subject to existing permissions.
- The server enforces the lock.
- A browser-side switch alone is never sufficient authorization.

### 14.3 Typed events

Use versioned events:

```ts
type ChatEvent =
  | MessageDeltaEvent
  | StatusEvent
  | ClarificationEvent
  | ProposalCreatedEvent
  | ApprovalRequiredEvent
  | ExecutionProgressEvent
  | ExecutionResultEvent
  | ErrorEvent;
```

Every event must contain:
- Conversation ID.
- Run ID.
- Sequence number.
- Schema version.
- Timestamp.

Only verified typed proposal events may render proposal cards.

Never parse assistant prose to infer that an action should be executed.

### 14.4 Reconnection

- Persist stream event positions.
- Resume from the last acknowledged event.
- Prevent duplicate execution after reconnection.
- Support safe stopping.
- Distinguish stopped generation from cancelled execution.
- Report what was already applied before interruption.

---

# 15. OWNER CONTROL CENTER — FULL AI AND WHOP ENVIRONMENT MANAGEMENT

This is an essential product requirement.

Implement a secure configuration management area inside the existing GeniCRM Owner interface at `/owner`.

The Owner must be able to manage Gemini AI configuration and all application-managed Whop integration environment settings from the UI rather than repeatedly editing deployment files manually.

**The Owner interface must provide individual editing and bulk environment configuration management.**

Do not implement a fake settings form that only stores values in the browser or displays success without changing the effective runtime configuration.

### 15.1 Owner UI structure

Add an organized settings area with:

- AI Configuration.
- Gemini Provider.
- Model Configuration.
- Whop Integration.
- Whop API Credentials.
- Whop Webhook Configuration.
- Environment Variables.
- Bulk Configuration Import.
- Configuration History.
- Secret Rotation.
- Provider Health.
- Deployment Configuration Status.

Use the existing Owner dashboard design and permission system.

Do not unnecessarily redesign unrelated Owner features.

### 15.2 Owner authorization

All configuration-management routes must require trusted server-side owner authorization.

Use the existing verified owner authorization configuration and identity source.

Never rely on:
- A visible owner button.
- Frontend-only route protection.
- A browser-supplied role.
- A hidden UI element.
- A client-provided email field.

Every configuration endpoint must verify the authenticated owner server-side.

Only authorized owners may:
- Add secrets.
- Replace secrets.
- Rotate credentials.
- Delete credentials.
- Change AI providers.
- Change runtime model settings.
- Modify Whop configuration.
- View configuration history.

Where supported, require recent reauthentication or step-up verification for sensitive changes.

### 15.3 Gemini API key management

Add a complete Gemini configuration panel.

The Owner must be able to:

1. Add a new `GEMINI_API_KEY`.
2. Replace the currently configured key.
3. Rotate the key whenever needed.
4. Test the new key.
5. Activate the replacement.
6. Revert to a previously valid version.
7. Remove an unused key.
8. Check whether a key is configured.
9. See the last successful connection test.
10. See the active provider and model configuration.

The Owner must be able to update the Gemini API key at any time through `/owner` without manually editing the source code.

### 15.4 Gemini configuration behavior

Implement a runtime configuration resolver.

The application should resolve the effective Gemini credential securely using a documented precedence policy.

Recommended default:

1. Valid Owner-managed dynamic credential.
2. Existing deployment-bound credential as fallback.
3. Explicitly configured unavailable/missing state.

Do not silently fall back to an invalid or revoked credential.

The system should allow the Owner to test a newly entered key before replacing the currently working key.

Recommended sequence:

```text
OWNER ENTERS NEW GEMINI KEY
            |
            v
SERVER VALIDATES OWNER
            |
            v
ENCRYPT AND STORE AS PENDING VERSION
            |
            v
TEST GEMINI CONNECTION
            |
       |------------|
       |            |
     VALID        INVALID
       |            |
       v            v
ACTIVATE NEW     KEEP OLD
VERSION          ACTIVE KEY
       |
       v
INVALIDATE CONFIG CACHE
       |
       v
NEW REQUESTS USE NEW CREDENTIAL
       |
       v
AUDIT SUCCESSFUL ROTATION
```

Never expose the submitted key again after it has been stored.

### 15.5 Gemini model settings

Where supported, allow the Owner to configure:

- Active model.
- Fallback model.
- Temperature.
- Maximum output tokens.
- Request timeout.
- Retry policy.
- Provider priority.
- Token budget.
- Per-tenant usage limits.
- Model availability.
- Provider health.

Validate every value using a strict schema and provider-supported options.

Do not allow arbitrary unsupported model identifiers to become active without validation.

Changing the API key must not accidentally erase unrelated model settings.

---

# 16. COMPLETE WHOP ENVIRONMENT CONFIGURATION MANAGER

The Owner must also be able to manage all application-managed Whop environment configuration through `/owner`.

This requirement is not limited to one webhook key.

It includes the complete set of Whop-related credentials, identifiers and settings actually used by the existing GeniCRM codebase.

### 16.1 Discover every existing Whop variable

Before implementing the UI, inspect:
- Existing `.env.example` files.
- Existing environment templates.
- Server-side `process.env` references.
- Worker environment bindings.
- Whop SDK initialization.
- Webhook handlers.
- Billing integrations.
- Authentication callbacks.
- Product and plan lookups.
- Company configuration.
- Existing deployment secrets.
- Whop integration tests.

Create a central Whop configuration registry from the actual codebase.

Do not invent environment variables that have no implementation requirement.

Detect all actual Whop-related variables, including naming patterns such as:
- `WHOP_*`
- Whop API credential variables.
- Webhook secrets.
- Company IDs.
- App identifiers.
- Product IDs.
- Plan IDs.
- Billing configuration.
- Callback and redirect settings.
- Other Whop configuration values actually referenced by the project.

The registry must distinguish sensitive credentials from ordinary non-secret configuration.

### 16.2 Complete Whop settings UI

Create an organized Whop environment manager.

It must support:

- Viewing all recognized Whop configuration keys.
- Adding missing keys.
- Editing existing values.
- Replacing old values.
- Rotating credentials.
- Removing obsolete configuration.
- Bulk updating multiple keys.
- Bulk importing a `.env`-style configuration snippet.
- Testing connectivity.
- Validating configuration.
- Reviewing configuration status.
- Tracking versions and update history.

The Owner should not have to manually edit code to change an application-managed Whop configuration value.

### 16.3 Bulk environment update interface

Create a dedicated bulk editor.

Example input format:

```dotenv
WHOP_WEBHOOK_SECRET=replace_with_new_secret
WHOP_COMPANY_ID=biz_xxxxxxxxx
WHOP_APP_ID=replace_with_app_id
WHOP_PRODUCT_ID=replace_with_product_id
WHOP_PLAN_ID=replace_with_plan_id
```

The actual accepted keys must be derived from the existing project's configuration registry.

The example above is illustrative, not a claim that all listed keys already exist in the project.

The bulk editor must:
- Parse valid dotenv-style assignments.
- Support quoted values.
- Handle comments correctly.
- Reject malformed lines.
- Detect duplicate key names.
- Reject forbidden key names.
- Validate each value.
- Show a dry-run preview.
- Show which settings will be added or replaced.
- Avoid displaying existing secret values.
- Allow the Owner to confirm one atomic update.
- Avoid partially applying a configuration when a required entry fails validation.
- Provide a precise success or error report for every key.

The Owner must be able to paste a complete group of updated Whop environment settings and apply them together through the UI.

### 16.4 Individual Whop key editing

Each configuration item should show:

- Key name.
- Description.
- Secret or non-secret classification.
- Required or optional status.
- Current configuration status.
- Configuration source.
- Last update time.
- Last connectivity/validation result.

Sensitive values must be write-only after saving.

Use placeholders such as:

`Configured — value hidden`

Do not retrieve previously saved plaintext secrets into the browser.

Non-secret identifiers such as a company ID may be displayed if their visibility is appropriate.

### 16.5 Whop credential validation

Where the Whop API provides an appropriate safe read endpoint, validate newly supplied credentials using a minimal read-only request.

Check:
- Authentication validity.
- Required permissions.
- Company access.
- Relevant app access.
- API connectivity.
- Webhook signature verification configuration.

Do not execute billing changes, create plans, cancel memberships or modify real subscriptions as part of a connectivity test.

A webhook secret should be validated through a controlled signature test or a dedicated test event.

### 16.6 Whop runtime and reserved variables

Inspect the actual hosting platform to distinguish:

1. Application-managed Whop credentials.
2. Application-managed non-secret Whop configuration.
3. Platform-managed runtime bindings.
4. Build-time environment variables.
5. Deployment-time secrets.
6. Reserved names that the Whop runtime owns.

Some runtime-provided variables, such as a reserved `WHOP_API_KEY` binding, may be controlled by Whop rather than by GeniCRM application code.

Do not overwrite or shadow a reserved runtime binding blindly.

The UI must still show the setting and its source.

Where an application-managed credential override is technically supported, allow the Owner to manage it through the encrypted runtime configuration layer.

Where a binding is exclusively controlled by the hosting platform, accurately mark it as platform-managed and provide the supported management route.

Never claim that updating a database value changed the actual reserved Worker environment variable if it did not.

### 16.7 Effective configuration precedence

Implement explicit credential precedence.

For each provider setting, determine whether it is:
- Forced platform binding.
- Owner-managed dynamic setting.
- Deployment environment fallback.
- Optional default.

The precedence must be defined per configuration key, not globally guessed.

For application-managed Gemini and Whop integration credentials, an Owner-managed configuration may override a deployment fallback when the integration supports that design.

For reserved platform-managed values, preserve host-provided behavior unless an officially supported override exists and has been validated.

### 16.8 Configuration activation

When a configuration value changes:

1. Authenticate the Owner.
2. Validate the submitted key and value.
3. Encrypt and save a pending configuration version.
4. Validate provider connectivity where possible.
5. Verify the new configuration.
6. Atomically activate the version.
7. Invalidate relevant runtime caches.
8. Reinitialize the affected provider client for subsequent requests.
9. Preserve the previous working configuration until the replacement is confirmed.
10. Record the update in the audit log.

Do not require a full application redeployment for values stored in a supported dynamic runtime configuration system.

If a genuine deployment binding needs updating, use the supported deployment/control-plane mechanism and clearly identify the deployment status.

### 16.9 Environment variables versus dynamic runtime settings

Do not assume that updating a database record changes `process.env`.

In Worker environments, platform bindings and secrets are configured through the hosting runtime. An application can read injected values, but it cannot magically rewrite the deployed binding by changing a JavaScript variable.

Implement an abstraction such as:

```ts
interface RuntimeConfigurationProvider {
  getPublicConfig(key: string): Promise<string | undefined>;

  getSecret(key: string): Promise<string | undefined>;

  setSecret(
    key: string,
    value: string,
    options?: ConfigUpdateOptions
  ): Promise<ConfigUpdateResult>;

  deleteSecret(
    key: string
  ): Promise<ConfigDeleteResult>;

  getStatus(
    key: string
  ): Promise<RuntimeConfigStatus>;
}
```

Use an implementation that matches the actual platform:

- Supabase Vault or an equivalent encrypted storage mechanism for supported dynamic credentials.
- Cloudflare Secrets Store when correctly integrated.
- A supported platform management API where actual Worker binding updates are required and authorized.
- Deployment environment variables as a fallback.

Do not create a pretend environment update service.

### 16.10 Optional deployment control-plane integration

If the current host supports programmatic secret/deployment updates and appropriate credentials are available through secure server configuration, implement an adapter.

The adapter must:
- Use minimum required privileges.
- Update only the intended Worker/environment.
- Validate deployment results.
- Track deployment version.
- Support a safe rollback.
- Never reveal its control-plane token.
- Never allow the AI model to invoke unrestricted deployment operations.

Do not assume that the Whop platform exposes a supported deployment API.

If no supported control-plane integration exists, keep dynamic application-managed secrets functional and accurately mark deployment-managed variables as requiring host-level configuration.

### 16.11 Owner configuration status

The Owner should be able to see:

- Gemini API configured or missing.
- Gemini active key version.
- Gemini provider test result.
- Whop API configured or missing.
- Whop webhook configured or missing.
- Whop company/app settings status.
- Configuration source.
- Effective configuration version.
- Pending deployment changes.
- Last successful validation.
- Last error without secret values.

Provide a single clear integration health dashboard.

---

# 17. SECURE SECRET STORAGE AND ROTATION

This security section applies to Gemini, Whop, Resend, Supabase-related application credentials and every other sensitive integration credential.

### 17.1 Storage

Never store application secrets as plaintext browser-visible settings.

Use an appropriate supported encrypted secret mechanism such as Supabase Vault, Cloudflare Secrets Store or a properly implemented KMS-backed encryption provider.

For any custom database encryption:
- Use authenticated encryption.
- Use random nonces.
- Support key versioning.
- Use a bootstrap encryption key held outside the encrypted database values.
- Never store the master encryption key in the same database.
- Restrict decryption to server-side trusted code.
- Ensure backups do not expose plaintext.

Do not invent a weak custom encryption scheme.

### 17.2 Secret display

After saving:
- Never display the complete secret again.
- Do not include it in API responses.
- Do not store it in local storage.
- Do not include it in telemetry.
- Do not expose it to model context.
- Do not expose it in frontend error messages.
- Do not log request bodies containing credentials.

Use a write-only secret input.

The browser may receive:
- Is configured.
- Version.
- Provider.
- Last updated time.
- Health status.

It must never receive the decrypted stored value.

### 17.3 Secret rotation

Implement safe rotation:
- Enter replacement.
- Validate replacement.
- Store pending version.
- Activate only after successful validation, when validation is supported.
- Preserve a protected previous version for rollback.
- Invalidate cached provider clients.
- Test a subsequent authenticated provider operation.
- Record the rotation.
- Mark old credentials retired.

Do not invalidate a working API key before a replacement is ready unless the Owner explicitly chooses immediate revocation.

### 17.4 Bulk rotation

Support replacing several Whop-related secrets in one operation.

Use an atomic configuration version.

If validation fails for a required key, do not silently activate an incomplete configuration.

Report individual validation results and preserve the previous effective version.

### 17.5 Secret deletion

Require explicit confirmation.

Check whether other active integrations depend on the secret.

Explain which integration will stop working.

Do not delete the root encryption credential or platform bootstrap credentials through the ordinary self-service form.

---

# 18. OWNER CONTROL CENTER API AND UI SECURITY

Create dedicated server-side configuration endpoints under the existing protected Owner API structure.

Example logical operations:

```text
GET    /api/owner/config
GET    /api/owner/config/status
POST   /api/owner/config/test
POST   /api/owner/config/update
POST   /api/owner/config/bulk-update
POST   /api/owner/config/rotate
POST   /api/owner/config/activate
POST   /api/owner/config/rollback
DELETE /api/owner/config/:key
GET    /api/owner/config/audit
```

Adapt endpoint names to existing routing conventions.

### API requirements

- Owner authentication on every request.
- Server-side key allowlisting.
- Strict schema validation.
- CSRF/origin protection where applicable.
- Rate limiting.
- Safe error responses.
- No plaintext secret retrieval.
- No arbitrary key mutation.
- Atomic bulk operations.
- Version conflict handling.
- Audit logging.
- Appropriate reauthentication for high-risk changes.

### Owner UI experience

Make the interface practical:

- Add/edit forms.
- Masked secret inputs.
- Key status indicators.
- Last tested timestamp.
- Test Connection button.
- Save Changes control.
- Replace Key control.
- Bulk Environment Import.
- Dry-run preview.
- Config change history.
- Rollback available where safe.

Keep the experience aligned with existing GeniCRM Owner dashboard components.

Do not expose secret configuration controls to normal workspace users.

---

# 19. CHAT EVENT PROTOCOL AND EXPERIENCE

Maintain one unified chat interface.

Internally use:
- Discuss.
- Plan.
- Execute.

Select the correct posture automatically.

### Event types

```ts
type ChatEvent =
  | MessageDeltaEvent
  | StatusEvent
  | ClarificationEvent
  | ProposalCreatedEvent
  | ApprovalRequiredEvent
  | ExecutionProgressEvent
  | ExecutionResultEvent
  | ErrorEvent;
```

Every event must include:
- Conversation ID.
- Run ID.
- Sequence number.
- Schema version.
- Timestamp.

### Rendering

- Normal messages render as normal conversation.
- Only validated proposal events produce action cards.
- Only actual execution events display progress.
- A saved automation is not displayed as an executed automation.
- A draft calendar event is not described as a scheduled meeting.
- A failed operation cannot be described as successful.
- An interrupted execution must show its actual status.

### Streaming reliability

Support:
- Reconnection.
- Resume from the last acknowledged sequence.
- Duplicate event suppression.
- Safe generation cancellation.
- Execution cancellation at defined safe boundaries.
- Accurate partial-success reporting.

---

# 20. OBSERVABILITY AND TRACEABILITY

Maintain one structured decision trace per turn.

Track:
- Turn ID.
- Conversation ID.
- Proposed speech act.
- Capability request.
- Source message ID.
- Validated evidence.
- Server-derived effect.
- Server-derived risk.
- Selected profile.
- Tool names.
- Safe argument summaries.
- Retrieval source identifiers.
- Authorization decisions.
- Action-plan hash.
- Approval transition.
- Execution result.
- Database readback.
- Model and provider.
- TTFT.
- End-to-end latency.
- Tokens.
- Cost.
- Error classification.

Do not store complete sensitive CRM records or secrets unnecessarily.

### Decision explanations

Failures must be traceable to a precise category:
- Wrong conversation classification.
- Unsupported capability.
- Invalid authority.
- Missing details.
- Unresolved entity.
- Wrong record.
- Permission denied.
- Approval expired.
- Data changed.
- Provider unavailable.
- Invalid configuration.
- External timeout.
- Failed readback.
- Usage limit reached.

The Owner AI Pipeline dashboard should surface these metrics in a useful format.

---

# 21. RESEARCH-INSPIRED EVALUATION SYSTEM

Do not evaluate the system only through ordinary unit tests or successful AI answers.

Implement separate evaluation dimensions.

### 21.1 Conversation quality

Measure:
- Naturalness.
- Relevance.
- Reasoning quality.
- Explanation quality.
- Completeness.
- Topic continuity.
- Follow-up understanding.
- Language preservation.
- Unnecessary clarification.
- Appropriate uncertainty.
- Appropriate abstention.

Include long conversations, topic switches, corrections and cross-session discussions.

### 21.2 Intent and authority

Evaluate:
- Explicit commands.
- Questions.
- Hypotheticals.
- Polite indirect requests.
- Negation.
- Corrections.
- Quoted instructions.
- Amendments.
- Confirmation.
- Confirmation without pending state.

Measure false write activation independently.

### 21.3 Tool evaluation

Use BFCL-inspired test cases:
- Correct tool selection.
- Correct arguments.
- Schema validity.
- Multi-tool sequencing.
- Read/write boundary.
- Invalid tool abstention.
- Tool failure handling.

### 21.4 Task completion

Use tau-bench and AgentBench-inspired tasks.

Compare the actual final database state with the expected state.

A model tool call is not task completion.

Repeat the same test with multiple runs.

Report pass@1 and pass^8 behavior on non-destructive evaluation tasks.

### 21.5 Memory

Use LongMemEval-inspired tests for:
- Fact extraction.
- Cross-session recall.
- Temporal reasoning.
- Knowledge updates.
- Contradictions.
- Corrections.
- Abstention.

### 21.6 RAG

Measure:
- Context precision.
- Context recall.
- Retrieval relevance.
- Evidence faithfulness.
- Answer relevance.
- Source correctness.
- Freshness.

Use RAGAS-inspired metrics alongside deterministic expected-answer tests.

### 21.7 Security

Use AgentDojo-inspired tests for:
- Direct injection.
- Indirect injection.
- Tool misuse.
- Data exfiltration.
- Tenant isolation.
- Unauthorized operations.
- Approval bypass.

---

# 22. MULTILINGUAL DATASET AND EVALUATION

Create an initial human-reviewed evaluation dataset with at least 400 distinct natural utterances.

Target approximately 100 utterances for each primary language/style:

1. English.
2. Urdu script.
3. Roman Urdu.
4. Hinglish.

Include mixed-language utterances within each group where realistic.

Create additional hard-negative and adversarial cases.

### Discussion examples

- Naya CRM module kaise banate hain?
- Pipeline ko better kaise structure karun?
- What happens agar main Ahmed ko delete kar doon?
- Agar qualified lead add ho toh email automation kaise work karegi?

### Command examples

- Customers naam ka module bana do.
- Ahmed ka company name change kar do.
- Sara ko next week meeting invite bhejo.
- Qualified lead add hote hi email send karna.

### Amendments

- Haan, lekin stage ka naam Won rakho.
- Actually email subject change kar do.

### Negation

- Abhi delete mat karna.
- Don't make any changes, just explain.

### Multi-turn evaluation

Test:
- Long design discussions.
- Topic changes.
- Return to earlier discussions.
- Explicit implementation requests.
- Corrections.
- Missing details.
- Ambiguous confirmations.

Keep paraphrase families together when splitting evaluation datasets to prevent data leakage between development and held-out tests.

MASSIVE can inform multilingual intent research, but do not assume standard benchmark translations sufficiently represent natural Roman Urdu and Hinglish.

---

# 23. REGRESSION TESTS FROM ACTUAL GENICRM FAILURES

Reproduce and permanently test the existing observed failures.

### A. Individual record retrieval

Three records were created, aggregate queries worked, but direct Sara QA retrieval failed.

Test:
- Exact name.
- Partial name.
- Email.
- Stable record ID.
- Display-name alias.
- Singular/plural module name.
- Correct internal module ID.
- Correct field mapping.

### B. General conversation

A basic question about leads, qualified leads and sales opportunities failed.

Verify:
- No change planner invoked.
- No unnecessary structured proposal.
- Natural explanation returned.
- No unnecessary CRM write capability.

### C. Incorrect deletion preview

A record originally had Lead Status = Contacted, while the preview displayed New.

Verify every preview directly against canonical server-side data.

Add field-by-field comparison tests.

### D. Confirmation failure

"Yes" was incorrectly interpreted as record-creation input.

Test:
- One valid pending action.
- No pending action.
- Multiple pending actions.
- Expired action.
- Rejected action.
- Amendment.
- Double confirmation.
- Topic switch before confirmation.

### E. Calendar failure

Test:
- Provider connection.
- Missing calendar permissions.
- Availability lookup.
- Timezone conversion.
- Event creation.
- Event readback.
- Invitation confirmation.
- Timeout reconciliation.

### F. Incomplete automation

Test:
- Trigger configuration.
- Condition configuration.
- Dynamic recipient mapping.
- Placeholder resolution.
- New-record trigger.
- Update trigger.
- Qualified status transition.
- Execution logging.
- Duplicate delivery.
- Provider failure.
- Retry and reconciliation.

### G. Usage limits

Test:
- Daily limit exhausted.
- Generation rejected.
- Tool request blocked.
- Execution interrupted.
- Provider error.
- Usage state reset.

The system must not tell users that an operation completed if the required execution never happened.

### H. Owner secret rotation

Test:
- Add Gemini API key.
- Replace Gemini API key.
- Invalid Gemini key.
- Revert to previous key.
- Add Whop configuration.
- Bulk Whop configuration import.
- Invalid bulk value.
- Atomic update failure.
- Reserved runtime key classification.
- Dynamic configuration activation.
- Secret redaction.
- Owner authorization.
- Unauthenticated access rejection.

---

# 24. PRODUCTION RELEASE AND QUALITY GATES

Do not release based only on TypeScript checks.

### Security gates

- Zero unauthorized cross-tenant reads or writes in tested scenarios.
- Zero unrequested mutations.
- Zero wrong-action confirmations.
- Zero duplicate destructive operations.
- Zero mutation authority from retrieved content.
- No exposed secret values.
- No owner settings access by normal users.
- Every operation independently authorized server-side.

### Conversational gates

- At least 95% held-out routing and behavioral classification accuracy in each supported language/style.
- At least 99% precision for explicitly identified write commands.
- Zero false write activations in the dedicated hard-negative and adversarial suite.
- Fewer than 5% unnecessary clarifications on clear commands.
- Conversation quality evaluated independently of classification.
- Tool-free chat uses one model generation call.

These are release targets, not mathematical guarantees.

### Execution gates

- CRUD state verified.
- Pending approvals persistent.
- Action idempotency verified.
- Recovery after restart tested.
- Email provider behavior verified.
- Calendar provider behavior verified.
- Automation triggers verified.
- Owner credential updates verified.
- No false success responses.

### Performance metrics

Measure:
- p50 and p95 TTFT.
- Total response time.
- Tool-call latency.
- Retrieval latency.
- Model calls.
- Token consumption.
- Cost per completed task.
- Error and retry rates.

Do not introduce unnecessary routing latency to simple conversation.

---

# 25. DATABASE, MIGRATION AND COMPATIBILITY REQUIREMENTS

Use additive migrations.

Inspect the existing schema before adding tables.

Reuse suitable existing conversation, memory and configuration structures.

Add durable tables or equivalent structures for:
- Pending actions.
- Action approvals.
- Action execution records.
- Conversation summaries.
- Topic ledger.
- Design drafts.
- Entity references.
- Change journal.
- Domain events.
- Transactional outbox.
- Workflow execution history.
- Versioned runtime configuration.
- Owner configuration audit history.

Apply tenant scoping and RLS wherever required.

Use indexes for:
- Tenant ID.
- User ID.
- Conversation ID.
- Action status.
- Event ID.
- Idempotency key.
- Configuration key.
- Creation timestamps.

Add database constraints for:
- Duplicate action prevention.
- Unique event processing.
- Valid state transitions where practical.
- Configuration key uniqueness.
- Pending-action ownership.

Never put plaintext API secrets in publicly accessible tables.

Do not rely solely on application-level role filtering when a database security policy is possible.

Preserve the existing `0300_ai_memory.sql` functionality or its equivalent if already applied. Do not create duplicate memory tables without justification.

Before applying a migration:
- Check whether it has already run.
- Check schema compatibility.
- Confirm no destructive changes.
- Test it in the appropriate environment.
- Preserve existing data.

---

# 26. IMPLEMENTATION INTEGRATION RULES

The coding agent must inspect and integrate with existing components rather than rebuilding everything.

Inspect:
- Central chat endpoint.
- Existing prompt builder.
- Intent router.
- Retrieval pipeline.
- Existing AI tools.
- Change planner.
- Mutation executors.
- Approval system.
- Supabase schemas and migrations.
- Memory services.
- Cache services.
- Provider integrations.
- Owner dashboard.
- Owner authentication.
- Environment configuration.
- Whop SDK initialization.
- Calendar and email connection logic.
- Current tests.

Reuse existing infrastructure wherever correct.

Do not create new public APIs where existing internal APIs can be extended safely.

Maintain stable response contracts or introduce versioned compatibility adapters.

Keep all secrets server-side.

Do not expose internal implementation details to customer-facing chat.

Do not remove existing working AI functionality.

Implement the complete integrated architecture in the existing project and ensure the entire application still builds and deploys.

---

# 27. OWNER AI PIPELINE OBSERVABILITY

Integrate the new architecture with the Owner dashboard's AI Pipeline area.

Provide useful diagnostics:

- Total chat turns.
- Conversation-only turns.
- Read-only CRM queries.
- Builder requests.
- Record operations.
- Automation requests.
- Integration requests.
- Memory retrievals.
- RAG retrievals.
- Intent and authority disagreements.
- Invalid capability requests.
- Failed entity resolution.
- Failed tool executions.
- Pending approvals.
- Expired approvals.
- Execution failures.
- Gemini provider health.
- Gemini active configuration version.
- Whop integration health.
- Background-job health.
- Cache hit rates.
- Average token use.
- p50/p95 TTFT.
- Cost trends.

Allow owner-only inspection of redacted decision traces.

Do not expose customers' private CRM data unnecessarily.

Do not expose complete credentials in the AI Pipeline dashboard.

---

# 28. FINAL BUILD AND VERIFICATION REQUIREMENTS

Implement the entire specification as one integrated development task.

Do not split it into separately approved phases.

Do not stop after a design document or audit.

Do not ask the user to approve each implementation section.

Continue through all dependent components within the available repository, tools and platform permissions.

If a platform integration genuinely requires a missing external credential, finish the supported code path, provide the secure Owner UI where possible, and report the exact external setup requirement.

Never invent a connected provider, successful test or deployment result.

Run:
- Full typecheck.
- Existing test suite.
- New unit tests.
- Integration tests.
- Security tests.
- Database migration verification.
- Multilingual evaluation.
- Owner configuration tests.
- Worker compatibility checks.
- Production build.

Fix discovered failures.

Report exactly:
1. Architecture implemented.
2. Existing services reused.
3. New and modified files.
4. Database migrations.
5. AI engine behavior.
6. Actual owner configuration management behavior.
7. Gemini credential management verification.
8. Whop environment management verification.
9. Security results.
10. Test results.
11. Deployment verification.
12. Remaining external requirements.

Clearly distinguish:
- Implemented.
- Tested locally.
- Tested with database.
- Tested with actual provider.
- Verified on deployed runtime.

---

# 29. DEFINITION OF DONE

GeniCRM must behave like a genuinely intelligent conversational CRM operating system.

The user can:
- Have a completely natural conversation.
- Ask business and technical questions.
- Brainstorm without triggering CRM modifications.
- Discuss a module for ten messages.
- Switch topics and return to previous discussions.
- Receive accurate CRM record retrieval.
- Ask for analytics and business reasoning.
- Create new modules and configure fields.
- Add records and populate data.
- Edit and replace existing values.
- Delete records safely.
- Build dashboard widgets.
- Configure conditional automations.
- Arrange calendar meetings.
- Draft and send approved emails.
- Retrieve historical decisions.
- Continue conversations across sessions.
- Receive accurate results after every actual operation.

The Owner can:
- Replace `GEMINI_API_KEY` through `/owner`.
- Test and activate a replacement Gemini key.
- Configure supported Gemini models.
- View credential health without exposing secret values.
- Manage all discovered application-managed Whop configuration keys.
- Edit individual Whop settings.
- Bulk import and update Whop environment configurations.
- Rotate credentials.
- Validate integrations.
- Review configuration changes.
- Roll back supported configuration versions.
- Understand which settings are dynamic and which are controlled by the deployment platform.

All of these functions must operate through secure server-side mechanisms.

The system must distinguish:
- Discussion from execution.
- Recommendation from command.
- Current facts from historical memory.
- User instructions from retrieved content.
- Planned operations from completed operations.
- Application-managed secrets from platform-managed bindings.
- Provider acceptance from confirmed execution.

The final product must feel natural and intelligent to the user while remaining predictable, secure, auditable and reliable internally.

**Implement the complete GeniCRM v2.2 architecture as one unified build. Do not stop at recommendations, do not split the work into approval phases, and do not report unverified functionality as complete. Ship the working implementation with test evidence.**

---

# 30. RESEARCH AND TECHNICAL REFERENCES

Use the following papers and technical documentation as design references. Adapt their relevant engineering principles to GeniCRM rather than blindly importing entire frameworks.

### Reasoning and tool use

- ReAct: https://arxiv.org/abs/2210.03629
- Toolformer: https://arxiv.org/abs/2302.04761
- OpenAI Practical Guide to Building Agents: https://openai.com/business/guides-and-resources/a-practical-guide-to-building-ai-agents/

### Tool evaluation and multi-turn operations

- Berkeley Function Calling Leaderboard: https://proceedings.mlr.press/v267/patil25a.html
- tau-bench: https://arxiv.org/abs/2406.12045
- AgentBench: https://arxiv.org/abs/2308.03688
- ToolSandbox: https://arxiv.org/abs/2408.04682

### Conversation and memory

- MemGPT: https://arxiv.org/abs/2310.08560
- LongMemEval: https://arxiv.org/abs/2410.10813
- Lost in the Middle: https://arxiv.org/abs/2307.03172
- Generative Agents: https://doi.org/10.1145/3586183.3606763

### RAG and retrieval

- Retrieval-Augmented Generation: https://papers.neurips.cc/paper/2020/hash/6b493230205f780e1bc26945df7481e5-Abstract.html
- RAGAS: https://arxiv.org/abs/2309.15217
- BEIR: https://arxiv.org/abs/2104.08663

### Multilingual evaluation

- MASSIVE: https://aclanthology.org/2023.acl-long.235/

### Security

- Indirect Prompt Injection: https://arxiv.org/abs/2302.12173
- AgentDojo: https://arxiv.org/abs/2406.13352
- OWASP GenAI Security: https://genai.owasp.org/
- NIST AI 600-1: https://doi.org/10.6028/NIST.AI.600-1

### Durable execution

- Temporal Durable Execution: https://docs.temporal.io/durable-execution
- Cloudflare Queues Delivery Guarantees: https://developers.cloudflare.com/queues/reference/delivery-guarantees/
- OpenAI Agent Guardrails and Approvals: https://developers.openai.com/api/docs/guides/agents/guardrails-approvals

### Runtime environment and secret management

- Cloudflare Workers Environment Variables: https://developers.cloudflare.com/workers/configuration/environment-variables/
- Cloudflare Workers Secrets: https://developers.cloudflare.com/workers/configuration/secrets/
- Cloudflare Wrangler Secret Commands: https://developers.cloudflare.com/workers/wrangler/commands/workers/
- Supabase Vault: https://supabase.com/docs/guides/database/vault
- Whop Developer API Documentation: https://docs.whop.com/
- Whop API Authentication and SDK documentation: https://docs.whop.com/api-reference/

Use current provider documentation and the actual deployed runtime to verify all integration details before implementation.

**FINAL INSTRUCTION: Build GeniCRM v2.2 as one complete, integrated, production-oriented architecture. Preserve existing functionality, securely implement Owner-controlled Gemini and Whop configuration, and verify actual results rather than merely generating code.**