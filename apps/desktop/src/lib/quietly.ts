/**
 * Lets `asked` fail unsaid. Every other failure is said on the status line (lib/messages);
 * `because` is there to make whoever keeps one quiet say why. The linter allows no other way.
 */
export function quietly<Answer>(asked: Promise<Answer>, because: string): Promise<Answer | undefined> {
  return asked.catch((problem: unknown) => {
    console.debug(`kept quiet, ${because}:`, problem);
    return undefined;
  });
}
