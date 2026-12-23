const bar = document.createElement('div')
bar.className = 'bar'
const pr = Object.assign(document.createElement('button'), { textContent: 'Печат / Print' })
pr.addEventListener('click', () => window.print())
const cl = Object.assign(document.createElement('button'), { textContent: 'Затвори / Close' })
cl.addEventListener('click', () => window.close())
bar.append(pr, cl)
document.body.prepend(bar)
if (new URLSearchParams(location.search).has('print')) window.print()
