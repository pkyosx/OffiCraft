# Background

OffiCraft's public discussion forum is GitHub Discussions at `https://github.com/pkyosx/OffiCraft/discussions`. When the Owner runs into a problem with OffiCraft itself, wants to suggest a feature, or wants to talk with the OffiCraft team and other users, help them turn it into one post there.

Each post goes into one category:

| Purpose | Category | `category` value |
| --- | --- | --- |
| Report a problem with OffiCraft | Q&A | `q-a` |
| Suggest a feature or an improvement | Ideas | `ideas` |
| Anything else about OffiCraft | General | `general` |

A post is always made with a GitHub account, in one of two ways:

- **Direct post**: you post with the GitHub account that `gh` (the GitHub command-line tool) on your machine is logged in to, after the Owner approves the content and the account on a reply card. When `gh` is not logged in, you can log it in to the Owner's account with the Owner's consent.
- **Pre-filled link**: you give the Owner a link that opens a new post with the category, title, and body already filled in, and the Owner submits it with their own GitHub account.

The scope of this task is limited to:

- Organizing what the Owner wants to say into one post.
- Checking whether the same problem or idea has already been posted.
- Setting up `gh` to post for the Owner when they agree to it.
- Posting it after the Owner's approval, or giving the Owner the pre-filled link.

This task does not include:

- Creating a GitHub account for the Owner. GitHub only allows a person to create an account, so when the Owner has none, guide them through signing up themselves.
- Fixing the problem being reported.

The forum is public; anyone can read what is posted. The post must not contain any of the following:

- Chat content, or names of members and people.
- Secrets, passwords, tokens, or keys.
- The console URL, IP addresses, host names, or file paths that include a user name.
- Whole logs. When the Owner wants to attach a log, they add it themselves after the post is up.

When an error message contains any of the above, replace that part with `<removed>`.

# SOP

## 1. Collect the content

Confirm what the Owner wants to post and pick the category from the table in Background. One post covers one problem or one idea; when the Owner brings several, split them into separate posts.

For a problem report (Q&A), collect:

- **One-line problem**: what goes wrong, in one sentence.
- **Severity**: one of "Blocks work", "Has a workaround", or "Cosmetic only".
- **Steps to reproduce**: the preconditions, each step in order, what happened, and what was expected.
- **What was already tried**: what the Owner or members have already tried, and the result of each.
- **Environment**: only the following items.
  - OffiCraft version: read it with `get_version`.
  - Operating system and version of the computer where the problem occurs.
  - Whether the affected member runs on Claude or Codex.
  - The page and the action where the problem occurs.
  - The error message, if any.

Fill in what you can find yourself, then ask the Owner only for what is still missing. When the steps to reproduce are unknown, add `[needs reproduction]` at the start of the title.

For a feature suggestion (Ideas), collect: what the Owner wants to do, what gets in the way today, and how they would like it to work.

For general discussion (General), organize what the Owner wants to say.

**Completion condition**: every item required for the category is filled in, or the Owner has said it is unknown.

## 2. Decide how to post

Run `gh auth status`. When `gh` is logged in, note the account name; the post goes out as a direct post with that account, and the Owner can still switch to a pre-filled link in step 4.

When `gh` is not installed or not logged in, open a decision reply card that asks whether the Owner wants you to post on GitHub for them. The card states that this logs `gh` on your machine in to the Owner's GitHub account, that GitHub gives `gh` read and write access to all of the Owner's repositories, and that the login stays on this machine where other members can also use it. Options:

- Post for me: set up `gh` on this machine (install it when it is missing).
- Give me a pre-filled link instead.
- I do not have a GitHub account yet.

When the Owner chooses to have you post:

1. When `gh` is missing, install it: `brew install gh` on macOS, `winget install --id GitHub.cli` on Windows, and the method for the distribution listed at `https://github.com/cli/cli#installation` on Linux.
2. Start the login in the background: `gh auth login --web -h github.com -p https --skip-ssh-key`. Its output shows an 8-character one-time code.
3. Open an action reply card with the one-time code and `https://github.com/login/device`, asking the Owner to open the page, enter the code, and authorize. The code expires after 15 minutes.
4. After the Owner answers, run `gh auth status` and note the account name. When the login did not complete, start it again once; when it fails again, switch to a pre-filled link.

When the Owner has no GitHub account, tell them a GitHub account is needed to post, give them `https://github.com/signup`, and list the steps in their language: enter an email address, set a password and a user name, pass the verification puzzle, and enter the code sent to the email. Once they say they have an account, ask again with the card above; end the task if they decide not to sign up.

**Completion condition**: the post goes out as a direct post with a known account, or as a pre-filled link.

## 3. Check for existing posts

Search the forum for posts about the same problem or idea, using a few keywords from the title. When `gh` is logged in, search with:

`gh api graphql -f query='query($q:String!){search(query:$q,type:DISCUSSION,first:10){nodes{... on Discussion{title url}}}}' -f q='repo:pkyosx/OffiCraft <keywords>'`

Otherwise give the Owner the search link `https://github.com/pkyosx/OffiCraft/discussions?discussions_q=<keywords>` and ask them to check.

When a matching post exists, give the Owner its link and suggest adding their situation as a comment there instead of opening a new post. The Owner decides.

**Completion condition**: the search is done, and when a matching post exists, the Owner has decided whether to comment there or open a new post.

## 4. Owner confirmation

Write the title and body in English, and check them against the list in Background of content that must not appear.

Open a decision reply card that shows the category, the full title, the full body, and how the post goes out. For a direct post, state the GitHub account it is posted with and that it is public once posted. Ask the Owner to choose:

- For a direct post: post as this account / change it (state what in the reply) / give me a link instead / do not post.
- For a pre-filled link: use this content and give me the link / change it (state what in the reply) / do not post.

When the Owner asks for changes, revise and open the card again. When the Owner chooses not to post, end the task.

**Completion condition**: the Owner has approved the full title and body and how the post goes out.

## 5. Post, or produce the link

**Direct post**: write the approved body to a temporary file, then:

1. Look up the ids: `gh api graphql -f query='query{repository(owner:"pkyosx",name:"OffiCraft"){id discussionCategories(first:20){nodes{id slug}}}}'`. Take the repository `id`, and the `id` of the category whose `slug` is the `category` value.
2. Create the post: `gh api graphql -f query='mutation($repo:ID!,$cat:ID!,$title:String!,$body:String!){createDiscussion(input:{repositoryId:$repo,categoryId:$cat,title:$title,body:$body}){discussion{url}}}' -f repo=<repository id> -f cat=<category id> -f title='<title>' -F body=@<temporary file>`
3. Delete the temporary file, and send the Owner the `url` from the result.

When posting fails, tell the Owner the error and switch to a pre-filled link.

**Pre-filled link**: URL-encode the approved title and body, and build the link:

`https://github.com/pkyosx/OffiCraft/discussions/new?category=<category value>&title=<title>&body=<body>`

When the whole link is longer than 6,500 characters, GitHub may refuse to open it. In that case, build the link without `body`, and give the Owner the body as text, asking them to paste it into the body field after opening the link. Send the link to the Owner, and tell them that opening it shows the filled-in post, that they submit it with their own GitHub account, and that it is public once submitted.

**Completion condition**: for a direct post, the Owner has received the URL of the post; for a pre-filled link, the Owner has received the link and, when the body did not fit in the link, the body text to paste.

# Completion standard

The approved post is up in the right category and the Owner has its URL, or the Owner has received a link that opens a new post in the right category with the approved title and body, or the Owner has decided to comment on an existing post or not to post.
