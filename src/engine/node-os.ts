// node:os in the engine bundle: what the kept code asks of it.
import { hostEnv } from "./host-env";

const os = {
  EOL: "\n",
  homedir: (): string => hostEnv().home,
  tmpdir: (): string => hostEnv().tmpdir,
  platform: (): string => "darwin",
};

export default os;
export const { EOL, homedir, tmpdir, platform } = os;
