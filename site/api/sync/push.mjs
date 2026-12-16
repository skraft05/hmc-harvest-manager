import { bindRoute } from '../../server.mjs'

const route = bindRoute('/api/sync/push')

export default route
export { route as POST }
