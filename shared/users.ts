export interface Member {
  id: string;
  login: string;
  addresses: string[];
  active: boolean;
  joined: boolean;
  revision: number;
}

export interface Directory {
  users: Member[];
  available: string[];
}
