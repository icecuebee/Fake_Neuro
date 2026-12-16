const repos = process.argv.slice(2);
(async () => {
  for (const repo of repos) {
    console.log('\n\n========== ' + repo + ' ==========');
    try {
      const r = await fetch('https://api.github.com/repos/' + repo + '/readme', {
        headers: { 'User-Agent': 'dsh-agent', Accept: 'application/vnd.github.raw' },
      });
      if (!r.ok) { console.log('HTTP ' + r.status); continue; }
      let t = await r.text();
      if (t.length > 6000) t = t.slice(0, 6000) + '\n...[truncated]';
      console.log(t);
    } catch (e) { console.log('ERR ' + e.message); }
  }
})();
