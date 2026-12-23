// Bulgarian and English for both screens. The key is the English text.
const BG = {
  'Sign in': 'Вход', 'Till': 'Каса', 'PIN': 'ПИН', 'Wrong PIN': 'Грешен ПИН', 'Too many tries. Wait {s} s.': 'Твърде много опити. Изчакайте {s} с.',
  'Set up this till': 'Настройка на касата', 'Shop name': 'Име на обекта', 'Your name': 'Вашето име', 'Manager PIN (4–8 digits)': 'ПИН на управителя (4–8 цифри)',
  'Set up': 'Готово', 'Setup is done on the till itself.': 'Настройката се прави на самата каса.',
  'Basket': 'Кошница', 'Empty': 'Празна', 'Total': 'Общо', 'Charge': 'Плащане', 'Clear': 'Изчисти', 'Other amount': 'Друга сума',
  'Name (optional)': 'Име (по желание)', 'Amount in AVER': 'Сума в AVER', 'Add': 'Добави', 'All': 'Всички',
  'Scan to pay with the Averato Messenger': 'Сканирайте, за да платите с Averato Messenger', 'or type the code': 'или въведете кода',
  'Waiting for the payment…': 'Чака се плащането…', 'The customer is paying…': 'Клиентът плаща…', 'Paid': 'Платено',
  'Expired': 'Изтече', 'Cancelled': 'Отказано', 'Not sent': 'Неизпратено', 'Cancel': 'Откажи', 'Try again': 'Опитай пак',
  'Receipt': 'Бележка', 'New sale': 'Нова продажба', 'expires in {t}': 'изтича след {t}',
  'Averato cannot be reached. Take the payment another way, or try again.': 'Averato не отговаря. Приемете плащането по друг начин или опитайте пак.',
  'The customer has started paying: wait for it to finish.': 'Клиентът е започнал плащане: изчакайте да приключи.',
  'Sales': 'Продажби', 'Products': 'Артикули', 'Settings': 'Настройки', 'Lock': 'Заключи', 'Back': 'Назад',
  'Today': 'Днес', 'Paid sales': 'Платени продажби', 'By product': 'По артикул', 'By staff': 'По служител',
  'Close the day': 'Приключи деня', 'Day closed (report № {n})': 'Денят е приключен (отчет № {n})', 'Download CSV': 'Изтегли CSV',
  'Refunds are made by the company\'s owner or operator, signed by the company\'s wallet, not at the till.': 'Връщания прави собственикът или операторът на фирмата с подписа на фирмения портфейл, не касата.',
  'Name': 'Име', 'Price (AVER)': 'Цена (AVER)', 'Category': 'Категория', 'Hidden': 'Скрит', 'Add product': 'Добави артикул', 'Save': 'Запази', 'Saved': 'Запазено',
  'Remove': 'Премахни', 'Staff': 'Служители', 'Add staff': 'Добави служител', 'Cashier': 'Касиер', 'Manager': 'Управител',
  'Receipt lines (address, EIK…)': 'Редове на бележката (адрес, ЕИК…)', 'Payment time (seconds)': 'Време за плащане (секунди)', 'Language': 'Език',
  'Customer screen': 'Екран за клиента', 'Open this address on the customer\'s screen:': 'Отворете този адрес на екрана за клиента:', 'New address': 'Нов адрес',
  'TEST CITY: test AVER, no value': 'ТЕСТОВ ГРАД: тестови AVER без стойност', 'Averato: connected': 'Averato: свързано', 'Averato: not reachable': 'Averato: няма връзка',
  'The merchant key was refused': 'Ключът на търговеца е отказан',
  'Welcome': 'Добре дошли', 'Thank you!': 'Благодарим!', 'Pay with AVER': 'Плащане с AVER', '1 AVER = 1 kWh · no fee': '1 AVER = 1 kWh · без такса',
  'Open': 'Отворена', 'No sales yet': 'Още няма продажби', 'Print': 'Печат', 'Close': 'Затвори', 'Manager only': 'Само за управител',
  'That PIN is already used': 'Този ПИН вече се използва', 'Something went wrong: {e}': 'Нещо се обърка: {e}', 'cancelled': 'отказани', 'expired': 'изтекли',
}
let lang = 'bg'
export const setLang = (l) => { lang = l === 'en' ? 'en' : 'bg'; document.documentElement.lang = lang }
export const getLang = () => lang
export function t(s, vars = {}) {
  const base = lang === 'bg' ? (BG[s] ?? s) : s
  return base.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '')
}
