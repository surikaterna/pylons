export type Handler<Input, Output> = (input: Input) => Promise<Output>;

export type AsyncHandler = Handler<never, unknown>;

type Service<Id extends string, Run extends AsyncHandler> = {
  id: Id;
  handler: Run;
  startup?: true;
};

export declare function defineService<const Id extends string, Run extends AsyncHandler>(service: Service<Id, Run>): Service<Id, Run>;

type Available<Contribution, Id extends string> = Contribution extends { requires: readonly string[] }
  ? Contribution & { requires: readonly Id[] }
  : Contribution;

type Plugin<Services, Contributions> = {
  id: string;
  name: string;
  version: string;
  services: Services;
  contributions: Contributions;
};

// Only service declarations supply IDs. Preserve each handler's signature in the inferred tuple.
export type DefinePlugin<Contribution> = <
  const Services extends readonly Service<string, AsyncHandler>[],
  const Contributions extends readonly Available<Contribution, NoInfer<Services[number]["id"]>>[],
>(
  plugin: Plugin<Services, Contributions>,
) => Plugin<Services, Contributions>;
