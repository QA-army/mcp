import { createQaArmyCloudServer } from "./src/server.js";

const { server, tools } = createQaArmyCloudServer();

export const {
  workspacesList,
  projectsList,
  projectsCreate,
  testsList,
  testsGet,
  testsCreate,
  testsRun,
  runsGet,
  runsEvidence,
  prsList,
  prsGet,
  signalsSend,
  signalsList,
  accountFreeTierStatus,
} = tools;

export default server;
