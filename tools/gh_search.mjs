const queries = process.argv.slice(2);
const gh = async (path) => {
  const r = await fetch('https://api.github.com' + path, {
    headers: { 'User-Agent': 'dsh-agent', 'Accept': 'application/vnd.github+json' },
  });
  if (!r.ok) throw new Error(path + ' -> ' + r.status);
  return r.json();
};
(async () => {
  for (const q of queries) {
    try {
      const d = await gh('/search/repositories?q=' + encodeURIComponent(q) + '&sort=stars&order=desc&per_page=8');
      console.log('### ' + q + ' (total ' + d.total_count + ')');
      for (const it of d.items) {
        console.log([
          it.full_name,
          '★' + it.stargazers_count,
          it.language || '-',
          (it.license && it.license.spdx_id) || 'none',
          'push:' + it.pushed_at.slice(0, 10),
          'arch:' + it.archived,
          (it.description || '').slice(0, 90),
        ].join(' | '));
      }
    } catch (e) {
      console.log('### ' + q + ' ERROR ' + e.message);
    }
  }
})();
