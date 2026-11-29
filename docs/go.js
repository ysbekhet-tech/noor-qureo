(function () {
  var origin = window.NOOR_ORIGIN || '';
  var adminPath = window.NOOR_ADMIN_PATH || '';
  if (!origin) return;
  var target = location.hash === '#admin' ? origin + adminPath : origin + '/';
  location.replace(target);
}());
