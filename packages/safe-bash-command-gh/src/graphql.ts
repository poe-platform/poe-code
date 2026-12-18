import type { GhHttpResponse } from "./types.js";
import { decodeUtf8 } from "./crypto-ssh.js";

type Data = Record<string, unknown>;
function object(value: unknown): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid GitHub GraphQL response");
  return value as Data;
}
function nodes(value: unknown): Data[] { return (object(value).nodes as Data[] | null) ?? []; }

// These selections describe gh's public JSON fields, rather than leaking REST objects.
const selections: Record<string, string> = {
  author: "{__typename login ...on User{id name}}",
  mergedBy: "{__typename login ...on User{id name}}",
  headRepositoryOwner: "{id login ...on User{name}}",
  headRepository: "{id name nameWithOwner}",
  milestone: "{number title description dueOn}",
  mergeCommit: "{oid}", potentialMergeCommit: "{oid}",
  autoMergeRequest: "{authorEmail commitBody commitHeadline mergeMethod enabledAt enabledBy{__typename login ...on User{id name}}}",
  reactionGroups: "{content users{totalCount}}",
  owner: "{id login}", parent: "{id name owner{id login}}", templateRepository: "{id name owner{id login}}",
  codeOfConduct: "{key name url}", contactLinks: "{about name url}", fundingLinks: "{platform url}",
  licenseInfo: "{key name nickname}", defaultBranchRef: "{name}", primaryLanguage: "{name}",
  latestRelease: "{publishedAt tagName name url}", issueTemplates: "{name title body about}", pullRequestTemplates: "{body filename}",
  watchers: "{totalCount}", issues: "(states:OPEN){totalCount}", pullRequests: "(states:OPEN){totalCount}",
};
const connections: Record<string, string> = {
  assignees: "id login name databaseId", labels: "id name description color",
  comments: "id author{login} authorAssociation body createdAt includesCreatedEdit isMinimized minimizedReason reactionGroups{content users{totalCount}} url viewerDidAuthor",
  reviews: "id author{login} authorAssociation body submittedAt state commit{oid} reactionGroups{content users{totalCount}}",
  latestReviews: "author{login} authorAssociation body submittedAt state",
  reviewRequests: "requestedReviewer{__typename ...on User{login} ...on Bot{login} ...on Team{organization{login} name slug}}",
  files: "path additions deletions changeType",
  commits: "commit{authors(first:100){nodes{name email user{id login}}} messageHeadline messageBody oid committedDate authoredDate}",
  projectCards: "project{name} column{name}",
  projectItems: 'project{title} status:fieldValueByName(name:"Status"){...on ProjectV2ItemFieldSingleSelectValue{optionId name}}',
  assignableUsers: "id login name", mentionableUsers: "id login name",
  repositoryTopics: "topic{name}", milestones: "number title description dueOn", projects: "id name number body resourcePath",
};

export function needsGraphqlField(field: string, data: Data): boolean {
  return field in selections && !["defaultBranchRef", "primaryLanguage"].includes(field) || field in connections || ["languages", "statusCheckRollup", "mergeStateStatus", "stateReason"].includes(field) || !(field in data);
}

function select(field: string, pageSize: number, cursor?: string, pullRequestId?: string): string {
  const page = `first:${pageSize}${cursor ? `,after:${JSON.stringify(cursor)}` : ""}`;
  if (connections[field]) return `${field}(${page}${field === "milestones" || field === "projects" ? ",states:OPEN" : ""}){nodes{${connections[field]}} pageInfo{hasNextPage endCursor}}`;
  if (field === "languages") return `languages(${page}){edges{size node{name}} pageInfo{hasNextPage endCursor}}`;
  if (field === "statusCheckRollup" || field === "checks") {
    const required = field === "checks" ? `isRequired(pullRequestId:${JSON.stringify(pullRequestId)})` : "";
    return `${field}:commits(last:1){nodes{commit{statusCheckRollup{contexts(${page}){nodes{__typename ...on StatusContext{context state targetUrl createdAt ${field === "checks" ? "description" : ""} ${required}} ...on CheckRun{name checkSuite{workflowRun{${field === "checks" ? "event" : ""} workflow{name}}} status conclusion startedAt completedAt detailsUrl ${required}}} pageInfo{hasNextPage endCursor}}}}}}`;
  }
  return field + (selections[field] ?? "");
}
function connection(field: string, value: unknown): Data | undefined {
  if (field in connections || field === "languages") return object(value);
  if (field === "statusCheckRollup" || field === "checks") {
    const commit = nodes(value)[0]?.commit;
    const rollup = commit && object(commit).statusCheckRollup;
    return rollup ? object(object(rollup).contexts) : { nodes: [] };
  }
  return undefined;
}
function author(value: unknown): Data | null {
  if (value === null) return null;
  const data = object(value);
  const isBot = data.__typename === "Bot";
  return { ...(data.id ? { id: data.id } : {}), is_bot: isBot, login: isBot ? `app/${data.login}` : data.login, ...(!isBot ? { name: data.name ?? "" } : {}) };
}
function reactions(value: unknown): unknown[] {
  return ((value ?? []) as Data[]).filter(item => Number(object(item.users).totalCount) > 0);
}
function exportField(field: string, value: unknown): unknown {
  if (field === "reviewDecision" || field === "stateReason") return value ?? "";
  if (field === "reactionGroups") return reactions(value);
  if (field === "licenseInfo" && value) return { ...object(value), nickname: object(value).nickname ?? "" };
  if (field === "author" || field === "mergedBy") return author(value);
  if (field === "autoMergeRequest" && value) { const data = object(value); return { ...data, enabledBy: author(data.enabledBy) }; }
  const list = connection(field, value);
  if (!list) return value;
  if (field === "languages") return list.edges;
  const items = (list.nodes ?? []) as Data[];
  if (field === "commits") return items.map(item => {
    const commit = object(item.commit);
    return { oid: commit.oid, messageHeadline: commit.messageHeadline, messageBody: commit.messageBody, committedDate: commit.committedDate, authoredDate: commit.authoredDate,
      authors: nodes(commit.authors).map(entry => ({ name: entry.name, email: entry.email, id: entry.user ? object(entry.user).id : "", login: entry.user ? object(entry.user).login : "" })) };
  });
  if (field === "comments") return items.map(item => ({ ...item, minimizedReason: item.minimizedReason ?? "", reactionGroups: reactions(item.reactionGroups) }));
  if (field === "reviews" || field === "latestReviews") return items.map(item => ({ id: "", commit: { oid: "" }, ...item, includesCreatedEdit: false, reactionGroups: reactions(item.reactionGroups) }));
  if (field === "labels") return items.map(item => ({ ...item, description: item.description ?? "" }));
  if (field === "assignees") return items.map(item => ({ id: item.id, login: item.login, name: item.name ?? "", databaseId: item.databaseId }));
  if (field === "projectItems") return items.map(item => ({ title: object(item.project).title, status: item.status ?? { optionId: "", name: "" } }));
  if (field === "repositoryTopics") return items.length ? items.map(item => item.topic) : null;
  if (field === "reviewRequests") return items.map(item => {
    const reviewer = object(item.requestedReviewer);
    return reviewer.__typename === "Team" ? { __typename: "Team", name: reviewer.name, slug: `${object(reviewer.organization).login}/${reviewer.slug}` } : { __typename: reviewer.__typename, login: reviewer.login };
  });
  if (field === "statusCheckRollup") return items.map(item => item.__typename === "CheckRun" ? {
    __typename: item.__typename, name: item.name, workflowName: item.checkSuite && object(item.checkSuite).workflowRun ? object(object(object(item.checkSuite).workflowRun).workflow).name : "",
    status: item.status, conclusion: item.conclusion ?? "", startedAt: item.startedAt, completedAt: item.completedAt ?? "0001-01-01T00:00:00Z", detailsUrl: item.detailsUrl,
  } : { __typename: item.__typename, context: item.context, state: item.state, targetUrl: item.targetUrl, startedAt: item.createdAt });
  return items;
}

export async function loadGraphqlFields(
  request: (path: string, method: string, body: unknown) => Promise<GhHttpResponse>,
  endpoint: string,
  repo: string,
  kind: "repo" | "pr" | "issue",
  number: number | undefined,
  fields: readonly string[],
  maxItems: number,
  pullRequestId?: string,
): Promise<Data> {
  if (!fields.length) return {};
  const [owner, name] = repo.split("/");
  const query = async (wanted: readonly string[], cursor?: string): Promise<Data> => {
    const selection = wanted.map(field => select(field, Math.min(100, maxItems), cursor, pullRequestId)).join(" ");
    const nested = kind === "repo" ? selection : `${kind === "pr" ? "pullRequest" : "issue"}(number:$number){${selection}}`;
    const response = await request(endpoint, "POST", {
      query: `query($owner:String!,$name:String!${kind === "repo" ? "" : ",$number:Int!"}){repository(owner:$owner,name:$name){${nested}}}`,
      variables: { owner, name, ...(kind === "repo" ? {} : { number }) },
    });
    const result = object(JSON.parse(decodeUtf8(response.body)));
    if (Array.isArray(result.errors) && result.errors.length) throw new Error(`GraphQL: ${result.errors.map(error => object(error).message).join("; ")}`);
    const repository = object(object(result.data).repository);
    return kind === "repo" ? repository : object(repository[kind === "pr" ? "pullRequest" : "issue"]);
  };
  const data = await query(fields);
  for (const field of fields) {
    if (!(field in data)) throw new Error(`GitHub GraphQL response omitted ${field}`);
    const first = connection(field, data[field]);
    if (first) {
      const key = field === "languages" ? "edges" : "nodes";
      const collected = ((first[key] ?? []) as unknown[]).slice(0, maxItems);
      let truncated = ((first[key] ?? []) as unknown[]).length > maxItems;
      const seen = new Set<string>();
      let current = first;
      while (object(current.pageInfo ?? {}).hasNextPage && collected.length < maxItems) {
        const cursor = object(current.pageInfo).endCursor;
        if (typeof cursor !== "string" || !cursor || seen.has(cursor)) throw new Error("GraphQL pagination repeated or omitted a cursor");
        seen.add(cursor);
        const page = await query([field], cursor);
        current = connection(field, page[field])!;
        truncated = ((current[key] ?? []) as unknown[]).length > maxItems - collected.length;
        collected.push(...((current[key] ?? []) as unknown[]).slice(0, maxItems - collected.length));
      }
      if (field === "checks" && (truncated || object(current.pageInfo ?? {}).hasNextPage)) throw new Error("PR checks incomplete: maxItems limit exceeded");
      first[key] = collected;
    }
    data[field] = exportField(field, data[field]);
  }
  return data;
}
