/** Incremental mechanical limits only. Persona/meaning still require model evaluation. */
export class SpeechFilter {
  text = ''; characters = 0; sentences = 0; depth = 0; stopped = false; lastTerminal = false;
  feed(delta) {
    let output = '';
    for (const char of delta) {
      if (this.stopped) break;
      if ('（([【'.includes(char)) { this.depth++; continue; }
      if ('）)]】'.includes(char)) { this.depth = Math.max(0, this.depth - 1); continue; }
      if (this.depth || /[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200d\ufe0f\ufe0e\u20e3]/u.test(char) || '`*#'.includes(char)) continue;
      const clean = /\s/u.test(char) ? ' ' : char;
      if (clean === ' ' && (!this.text || this.text.endsWith(' '))) continue;
      if (this.characters >= 200 || this.sentences >= 3) {
        if (clean === ' ') continue;
        this.stopped = true; break;
      }
      const terminal = /[。！？!?.]/u.test(clean);
      if (terminal && !this.lastTerminal) this.sentences++;
      this.lastTerminal = terminal;
      output += clean; this.text += clean; this.characters++;
    }
    return output;
  }
}
