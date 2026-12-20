(function () {
  try {
    var t = localStorage.getItem("homenet-theme") || "light";
    var dark = t === "dark";
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  } catch (e) {}
})();
