// Pulls public numbers for the profile cards from the GitHub GraphQL API
// and writes them to profile/data/github.json. Needs GITHUB_TOKEN.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await readFile(path.join(DIR, 'config.json'), 'utf8'));
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;

if (!token) {
  console.log('No GITHUB_TOKEN set, skipping fetch. The cards will use sample data.');
  process.exit(0);
}

const QUERY = `
query ($login: String!, $after: String) {
  user(login: $login) {
    followers { totalCount }
    pullRequests { totalCount }
    issues { totalCount }
    repositories(ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC, first: 100, after: $after) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes {
        stargazerCount
        languages(first: 20, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name } }
        }
      }
    }
    contributionsCollection {
      totalCommitContributions
      restrictedContributionsCount
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount contributionLevel } }
      }
    }
  }
}`;

async function gql(variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      authorization: `bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': `${config.username}-profile-cards`,
    },
    body: JSON.stringify({ query: QUERY, variables }),
  });
  if (!res.ok) throw new Error(`GitHub API answered ${res.status}: ${await res.text()}`);
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
  if (!json.data.user) throw new Error(`User "${config.username}" not found`);
  return json.data.user;
}

const LEVELS = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };

let user = await gql({ login: config.username, after: null });
const first = user;
const repos = [...user.repositories.nodes];
while (user.repositories.pageInfo.hasNextPage) {
  user = await gql({ login: config.username, after: user.repositories.pageInfo.endCursor });
  repos.push(...user.repositories.nodes);
}

const langs = new Map();
let stars = 0;
for (const repo of repos) {
  stars += repo.stargazerCount;
  for (const edge of repo.languages.edges) {
    langs.set(edge.node.name, (langs.get(edge.node.name) || 0) + edge.size);
  }
}

const cc = first.contributionsCollection;
const data = {
  sample: false,
  followers: first.followers.totalCount,
  repos: first.repositories.totalCount,
  stars,
  commits: cc.totalCommitContributions + cc.restrictedContributionsCount,
  prs: first.pullRequests.totalCount,
  issues: first.issues.totalCount,
  languages: [...langs].map(([name, size]) => ({ name, size })).sort((a, b) => b.size - a.size),
  calendar: {
    total: cc.contributionCalendar.totalContributions,
    weeks: cc.contributionCalendar.weeks.map((w) =>
      w.contributionDays.map((d) => ({
        date: d.date,
        count: d.contributionCount,
        level: LEVELS[d.contributionLevel] ?? 0,
      })),
    ),
  },
};

await mkdir(path.join(DIR, 'data'), { recursive: true });
await writeFile(path.join(DIR, 'data', 'github.json'), JSON.stringify(data, null, 2) + '\n');
console.log(
  `Fetched ${config.username}: ${data.calendar.total} contributions, ${data.repos} repos, ${data.stars} stars.`,
);
