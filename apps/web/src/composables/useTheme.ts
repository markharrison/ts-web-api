import { ref } from "vue";

export type Theme = "dark" | "light" | "ocean";

const themes: Theme[] = ["ocean", "light", "dark"];
const saved = localStorage.getItem("thor-theme") as Theme | null;
const theme = ref<Theme>(saved && themes.includes(saved) ? saved : "ocean");

function apply(value: Theme) {
  document.documentElement.dataset.theme = value;
  localStorage.setItem("thor-theme", value);
  theme.value = value;
}

apply(theme.value);

export function useTheme() {
  function cycleTheme() {
    const index = themes.indexOf(theme.value);
    apply(themes[(index + 1) % themes.length] ?? "ocean");
  }

  return { theme, cycleTheme };
}
