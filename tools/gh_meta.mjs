const repos = process.argv.slice(2);
(async () => {
  for (const repo of repos) {
    try {
      const r = await fetch('https://api.github.com/repos/' + repo, { headers: { 'User-Agent': 'dsh-agent' } });
      if (!r.ok) { console.log(repo + ' HTTP ' + r.status); continue; }
      const d = await r.json();
      console.log([
        d.full_name, '★' + d.stargazers_count, 'size=' + d.size + 'KB',
        (d.license && d.license.spdx_id) || 'none',
        'branch=' + d.default_branch,
        'push=' + d.pushed_at.slice(0, 10),
        'archived=' + d.archived,
        'topics=' + (d.topics || []).join(','),
      ].join(' | '));
    } catch (e) { console.log(repo + ' ERR ' + e.message); }
  }
})();
